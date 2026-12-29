# Google Flow Video Studio

基于开源项目 [ZeroLu/open-canvas](https://github.com/ZeroLu/open-canvas) 改造，深度集成 **`gflow` CLI & MCP Server** 的本地优先 Google Flow 视频创作工作台。

- **零第三方 API Key**：默认直接使用本机已登录的 `gflow`（Google Flow 会话）和 `data/media/` 本地磁盘存储（支持 HTTP Range 流式拖拽播放）。
- **双通道执行引擎（MCP + CLI）**：自动优先连接 `gflow serve`（Streamable HTTP + SEP-2663 `wait=false` 异步任务轮询与取消），不可达时无缝回退到本地 `gflow` CLI（按 profile FIFO 串行队列防锁冲突）。
- **完整 Google Flow 视频工作流**：
  - 生图：`gflow-nano-banana-3`（默认）、`gflow-nano-banana-2`、`gflow-nano-banana-2-lite`（14 种画幅、1k/2k、支持参考图）
  - 生视频：`gflow-omni-1.2-flash`（默认，3–15s、360p/720p）、`gflow-omni-1.2`（视频编辑）、`gflow-veo-3.1-lite`、`gflow-veo-3.1-lite-lp`
  - 视频模式：自动推导 / 首帧 I2V / 首尾帧 I2V / 参考图与 `@角色` R2V / **视频编辑 (Edit)** / **视频续写 (Extend)** / **多段无积分拼接 (FFmpeg Assemble)**
  - 配音：`gflow-edge-tts`（免费中文/英文多音色）、`gflow-gemini-tts`
- **内置 Studio MCP Server**：支持 `stdio`（`npm run mcp`）与 `HTTP`（`/api/mcp`），可由 Antigravity、Claude Code、Cursor、Codex 直接创建画布、搭建分镜节点、连线、执行并轮询出片。
- **积分安全护栏**：全局及单节点支持 `maxCredits` 上限（设为 `0` 时仅询价不扣费），且内置运行中取消按钮。

## 快速开始

### 1. 环境要求
- Node.js >= 20（已验证 v24）
- `gflow` CLI（已安装并完成 `gflow auth login`）
- `ffmpeg` & `ffprobe`（用于本地免积分多段视频与旁白自动混音拼接）

### 2. 安装依赖
```bash
npm install
```

### 3. 启动 `gflow` HTTP MCP 守护进程（推荐）
会自动将 `data/media/` 配置为 `GFLOW_CLI_OUTPUT_DIR` 与 `GFLOW_CLI_MCP_INPUT_DIRS`：
```bash
npm run gflow:serve
```
（不启动也没关系，工作台会自动回退到直接调用本地 `gflow` CLI。）

### 4. 启动视频工作台
```bash
npm run dev
```
打开 `http://localhost:3000/zh/canvas`，可一键选择 4 套视频工作流模板：
1. **快速文生视频 (Omni 1.2 Flash)**
2. **首尾帧转场短片 (Nano Banana 3 → Omni)**
3. **多镜头分镜成片 (关键帧 ×2 → 双镜头视频 + Edge TTS 配音 → FFmpeg 无积分拼接)**
4. **视频续写与风格重绘 (Extend / Edit)**

## 接入外部 AI Agent（Studio MCP Server）

### stdio 模式
```json
{
  "mcpServers": {
    "google-flow-video-studio": {
      "command": "npm",
      "args": ["run", "mcp"],
      "cwd": "/Users/linjt/Documents/projects/vedio-studio"
    }
  }
}
```

### Streamable HTTP 模式（需先运行 `npm run dev` 或 `npm run start`）
```json
{
  "mcpServers": {
    "google-flow-video-studio-http": {
      "url": "http://127.0.0.1:3000/api/mcp"
    }
  }
}
```

### 暴露的 MCP 工具
- 画布管理：`studio_list_canvases`、`studio_get_canvas`、`studio_list_templates`、`studio_create_canvas`、`studio_delete_canvas`、`studio_bind_flow_project`
- 节点与连线：`studio_upsert_node`（支持导入本地图片/视频/音频）、`studio_connect_nodes`、`studio_delete_node`
- 执行与控制：`studio_execute_node`、`studio_get_run`、`studio_cancel_run`
- Google Flow 资源：`studio_gflow_status`、`studio_gflow_projects`、`studio_gflow_characters`、`studio_gflow_create_character`

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | 启动 Next.js 开发服务 |
| `npm run build` | 生产构建 |
| `npm run start` | 启动生产服务 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm test` | 运行零积分消耗的单元测试与集成测试 |
| `npm run gflow:serve` | 启动对齐 `data/media` 的 `gflow` MCP HTTP 守护进程 |
| `npm run mcp` | 启动 Studio stdio MCP Server |
