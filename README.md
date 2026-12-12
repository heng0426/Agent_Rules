# Agent Rules

Windows 本地 Agent 全局规则管理工具：以一份独立权威文本作为唯一真相源（Single Source of Truth），将各 Agent 全局规则文件作为其投影副本，支持实时一致性校验、并排/统一 Diff、受管区块保护、双向回写与快照回滚。

## 核心特性

- **单一权威文本 + 多副本投影**：权威文本默认存放于 `<系统 Documents>\HengSwDoc\Agent_Rules\AGENTS.md`（支持自定义指向任意本地路径或 Git 仓库），支持应用内编辑与一键外部编辑器打开。
- **3 点状态机一致性校验**：同时对比权威源、目标副本与上次同步基线，精确区分 `已同步 / 源已更新 / 副本已修改 / 双向冲突 / 首次差异 / 文件缺失 / 未插入受管标记 / 标记损坏`。
- **整文件 + 受管区块双模式**：默认 1:1 整文件投影；对 `MEMORY.md` 等混含动态内容的文件采用受管区块（`<!-- AGENT_RULES:START -->` / `<!-- AGENT_RULES:END -->`），保护区块外内容逐字节无损，缺失标记时拒绝整文件覆盖并提供顶部/末尾安全插入。
- **动态多用户目录发现**：内置 WorkBuddy（`~/.workbuddy/user-*/MEMORY.md`）动态规则，自动发现全部用户目录并独立维护基线、状态、快照与忽略开关；同时内置 Antigravity、Codex、DeepSeek Harness (`dsh`)、Claude Code、Gemini CLI、OpenCode、Windsurf、GitHub Copilot CLI、OpenClaw 等经核实路径预设，支持任意自定义单文件与目录规则。
- **安全回写与快照回滚**：回写支持「仅回写权威源」与「回写并同步其余无冲突副本」（自动跳过保护有本地改动的副本）；任何覆写前采用同目录临时文件原子替换，并按目标滚动保留最近 20 份快照支持 Diff 预览与一键回滚。
- **Liquid Glass 桌面体验**：基于 Tauri v2 + React 19 + Tailwind CSS v4 + `bilalgursen/liquid-glass`，窗口打开期间实时防抖监听文件变更，单实例运行，关闭窗口即退出。

## 开发与构建

```powershell
# 安装前端依赖
npm.cmd install

# 运行后端单元测试与全流程 E2E 测试
cargo test --manifest-path src-tauri/Cargo.toml

# 启动桌面开发模式
npm.cmd run tauri dev

# 构建独立发布版可执行文件（产物位于 D:\Develop\Build\cargo-target\agent-rules\release\AgentRules.exe）
npm.cmd run tauri build
```
