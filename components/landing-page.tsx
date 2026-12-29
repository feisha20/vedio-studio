'use client';

import {
  ArrowRight,
  Cpu,
  Film,
  Layers,
  Mic,
  Sparkles,
  Terminal,
  Workflow,
} from 'lucide-react';

import { Link } from '@/i18n/navigation';
import { Button } from '@/shared/components/ui/button';

export function LandingPage() {
  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-5">
          <div className="flex items-center gap-2">
            <span className="inline-flex size-7 items-center justify-center rounded-lg bg-indigo-600 text-white">
              <Sparkles className="size-4" aria-hidden="true" />
            </span>
            <span className="text-sm font-semibold text-slate-900">
              Google Flow 视频工作台
            </span>
          </div>
          <Button
            asChild
            size="sm"
            className="h-8 bg-indigo-600 text-xs font-medium text-white hover:bg-indigo-700"
          >
            <Link href="/canvas">
              进入工作台
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-5 py-12">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-3 py-1 text-xs font-medium text-indigo-700">
            <Workflow className="size-3.5" aria-hidden="true" />
            本地优先 · Google Flow 节点式视频工作台
          </span>
          <h1 className="mt-5 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
            清爽、紧凑的 Google Flow
            <span className="text-indigo-600"> 视频创作画布</span>
          </h1>
          <p className="mt-3 text-sm leading-6 text-slate-600 sm:text-base">
            零第三方密钥，直连本机 gflow 会话与 MCP 守护进程。在同一画布串联
            Nano Banana 生图、Omni 1.2 / Veo 3.1 Lite 视频、Edge TTS 免费配音与本地 FFmpeg 无积分拼接。
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <Button
              asChild
              className="h-10 bg-indigo-600 px-5 text-sm font-medium text-white hover:bg-indigo-700"
            >
              <Link href="/canvas">
                打开视频工作台
                <ArrowRight className="size-4" aria-hidden="true" />
              </Link>
            </Button>
          </div>
        </div>

        <div className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[
            {
              icon: Film,
              title: '全模式视频管线',
              desc: '文生视频、首帧/首尾帧转场、参考图/@角色、视频编辑、视频续写一站完成。',
            },
            {
              icon: Layers,
              title: '固定检查器不遮挡',
              desc: '浅色紧凑节点卡 + 右侧 332px 属性栏，调参数和写提示词再也不遮挡画布。',
            },
            {
              icon: Mic,
              title: '免费配音与无积分拼接',
              desc: '内置 Edge TTS 中英文配音与本地 FFmpeg 多轨自动混音拼接。',
            },
            {
              icon: Terminal,
              title: '双向 MCP 自动化',
              desc: '同时支持本地 gflow 服务与工作台 MCP 接口，可由 AI 助手直接搭分镜并出片。',
            },
          ].map((item) => (
            <div
              key={item.title}
              className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs"
            >
              <span className="inline-flex size-8 items-center justify-center rounded-lg border border-indigo-200 bg-indigo-50 text-indigo-600">
                <item.icon className="size-4" aria-hidden="true" />
              </span>
              <h2 className="mt-3 text-sm font-semibold text-slate-900">
                {item.title}
              </h2>
              <p className="mt-1.5 text-xs leading-5 text-slate-600">
                {item.desc}
              </p>
            </div>
          ))}
        </div>

        <div className="mt-10 flex items-center justify-center gap-2 text-xs text-slate-500">
          <Cpu className="size-3.5" aria-hidden="true" />
          本地优先 · 媒体保存在 data/media · 积分安全上限护栏
        </div>
      </main>
    </div>
  );
}
