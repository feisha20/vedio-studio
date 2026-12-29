#!/usr/bin/env python3
"""Credit-free sync of Google Flow character thumbnails into local media cache.

Reads the project's ``Zzl0ze`` frame via ``FlowApiClient._read_migrated_project``
to collect active CHARACTER entities and their authorized portrait download URLs,
saves each portrait image locally (without ever printing or persisting signed
URLs), and emits pure JSON on stdout.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import re
import sys
from pathlib import Path
from typing import Any


def _emit(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def _safe_stem(value: str) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", value or "")
    return cleaned or "char"


def _find_existing(out_dir: Path, stem: str) -> Path | None:
    for ext in ("jpg", "jpeg", "png", "webp"):
        candidate = out_dir / f"{stem}.{ext}"
        if candidate.is_file() and candidate.stat().st_size > 0:
            return candidate
    return None


async def _sync_thumbs(
    project_id: str,
    out_dir_str: str,
    profile_arg: str | None,
    force: bool,
) -> dict[str, Any]:
    from gflow_cli.api.client import FlowApiClient
    from gflow_cli.config import get_settings
    from gflow_cli.profile_store import resolve_profile

    settings = get_settings()
    profile_name = profile_arg or settings.profile or resolve_profile(None)
    profile_dir = settings.profile_subdir(profile_name)

    out_dir = Path(out_dir_str).expanduser().resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    items: list[dict[str, Any]] = []
    async with FlowApiClient(profile_dir=profile_dir) as client:
        read = await client._read_migrated_project(project_id)
        for ch in read.characters:
            stem = _safe_stem(ch.entity_id)
            local_path: str | None = None

            if not force:
                existing = _find_existing(out_dir, stem)
                if existing is not None:
                    local_path = str(existing)

            if local_path is None:
                media_id = ch.thumbnail_media_id or (
                    read.primary_media_ids.get(ch.workflow_ids[0])
                    if ch.workflow_ids
                    else None
                )
                url = read.media_urls.get(media_id) if media_id else None
                if url:
                    try:
                        written = await client._download_migrated(
                            url, out_dir / f"{stem}.png"
                        )
                        written_path = Path(written)
                        if written_path.is_file() and written_path.stat().st_size > 0:
                            local_path = str(written_path)
                    except Exception:
                        # Degrade cleanly per character; never print signed URLs.
                        local_path = None

            items.append(
                {
                    "entity_id": ch.entity_id,
                    "display_name": ch.display_name,
                    "voice": ch.voice,
                    "personality": ch.personality,
                    "thumbnail_media_id": ch.thumbnail_media_id,
                    "workflow_ids": list(ch.workflow_ids),
                    "local_path": local_path,
                }
            )

    return {
        "status": "ok",
        "project_id": project_id,
        "characters": items,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Sync Flow character portraits into local cache"
    )
    parser.add_argument("--project", required=True, help="Flow project ID")
    parser.add_argument("--out-dir", required=True, help="Output directory")
    parser.add_argument("--profile", default=None, help="gflow profile name")
    parser.add_argument(
        "--force", action="store_true", help="Re-download existing cached portraits"
    )
    args = parser.parse_args()

    try:
        import structlog

        logging.basicConfig(stream=sys.stderr, level=logging.WARNING)
        structlog.configure(
            logger_factory=structlog.PrintLoggerFactory(file=sys.stderr),
        )
    except Exception:
        pass

    try:
        result = asyncio.run(
            _sync_thumbs(args.project, args.out_dir, args.profile, args.force)
        )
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
