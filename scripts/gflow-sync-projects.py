#!/usr/bin/env python3
"""Credit-free sync of ALL remote Google Flow projects into gflow.db.

Unlike ``gflow data sync --names`` (which skips projects absent from gflow.db and
cannot read macOS encrypted cookies via wire reads), this helper reuses
``gflow_cli.api.client.FlowApiClient`` to open ``https://flow.google.com/`` with
the profile's Playwright session, intercept ``UpteDb`` project-listing responses,
and upsert newly created (including empty web-created) projects into gflow.db.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import uuid
from typing import Any


def _emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


async def _sync_projects(profile_arg: str | None) -> dict[str, Any]:
    from gflow_cli.api.client import FlowApiClient
    from gflow_cli.api.transports.batchexecute import parse_frames
    from gflow_cli.config import get_settings
    from gflow_cli.data.models import ProjectRecord
    from gflow_cli.data.repository import DataRepository
    from gflow_cli.data.store import DataStore
    from gflow_cli.profile_store import resolve_profile
    from gflow_cli.services.project_title_sync import _parse_page

    settings = get_settings()
    profile_name = profile_arg or settings.profile or resolve_profile(None)
    profile_dir = settings.profile_subdir(profile_name)
    db_path = settings.resolved_db_path()

    found: dict[str, str] = {}
    pending_tasks: list[asyncio.Task[None]] = []
    saw_listing = False

    async with FlowApiClient(profile_dir=profile_dir) as client:
        page = await client._checkout_page()
        try:
            async def on_response(resp: Any) -> None:
                nonlocal saw_listing
                url = getattr(resp, "url", "") or ""
                if "batchexecute" not in url or "UpteDb" not in url:
                    return
                try:
                    txt = await resp.text()
                    for rid, payload in parse_frames(txt):
                        if rid == "UpteDb":
                            titles, listed, _token = _parse_page(payload, first=not saw_listing)
                            saw_listing = True
                            for pid in listed:
                                title = titles.get(pid, "").strip()
                                if pid not in found or title:
                                    found[pid] = title or found.get(pid, "")
                except Exception:
                    # Keep listening for any subsequent UpteDb frame
                    pass

            def handle_response(resp: Any) -> None:
                pending_tasks.append(asyncio.create_task(on_response(resp)))

            page.on("response", handle_response)
            await page.goto(
                "https://flow.google.com/",
                wait_until="domcontentloaded",
                timeout=30_000,
            )

            for _ in range(50):
                if saw_listing:
                    break
                await asyncio.sleep(0.3)

            # Allow any follow-up UpteDb frame to settle
            await asyncio.sleep(1.0)
            if pending_tasks:
                await asyncio.gather(*pending_tasks, return_exceptions=True)
        finally:
            client._checkin_page(page)

    if not saw_listing:
        raise RuntimeError(
            "Timed out waiting for Google Flow project listing (UpteDb) response."
        )

    added = 0
    changed: dict[str, str] = {}
    with DataStore.open(db_path) as store:
        repo = DataRepository(store)
        repo.upsert_profile(profile_name, profile_dir)
        catalog = repo.project_titles(profile_name)

        for pid, title in found.items():
            clean_title = title.strip() or "Untitled Project"
            if pid not in catalog:
                repo.upsert_project(
                    ProjectRecord(
                        id=str(uuid.uuid4()),
                        profile_name=profile_name,
                        flow_project_id=pid,
                        title=clean_title,
                        source="flow-sync",
                    )
                )
                added += 1
            elif title.strip() and catalog[pid] != title.strip():
                changed[pid] = title.strip()

        if changed:
            repo.update_project_titles(profile_name, changed)

    return {
        "status": "ok",
        "profile": profile_name,
        "remote_count": len(found),
        "added": added,
        "updated": len(changed),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Sync remote Flow projects into gflow.db")
    parser.add_argument("--profile", default=None, help="gflow profile name")
    args = parser.parse_args()

    try:
        # Ensure structured logs do not corrupt stdout JSON
        import structlog, logging

        logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
        structlog.configure(
            logger_factory=structlog.PrintLoggerFactory(file=sys.stderr),
        )
    except Exception:
        pass

    try:
        result = asyncio.run(_sync_projects(args.profile))
        _emit(result)
        return 0
    except Exception as exc:
        _emit(
            {
                "status": "fail",
                "error": {
                    "title": type(exc).__name__,
                    "detail": str(exc),
                },
            }
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
