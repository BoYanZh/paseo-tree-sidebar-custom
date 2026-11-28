树状侧栏面向在 Paseo 中同时运行多个编程代理（例如 Claude Code、Codex、OpenCode 和 Pi）的用户。子代理嵌套显示在启动它们的代理之下，它们的聊天可以并排放在同一个屏幕上。它还会显示你其他 Claude 和 Codex 账号的用量，它的 `/mcp` 和 `/plugins` 屏幕管理 Claude Code、Codex 和 Antigravity。

## 代理树侧边栏

在“设置 → 侧边栏 → 侧边栏视图”中选择树状侧栏（Tree Sidebar）即可启用。以血缘为主：子代理按任意层级显示在启动它们的代理之下，即使它们运行在别的 worktree 或别的项目里。每一行会显示提供方，以及代理是在运行、等待权限确认还是已失败。

- 工作区行代表其中的第一个代理；同一工作区里其他顶层代理各占一行。行上会显示该工作区打开的终端和脚本数量（点一下即可打开），以及它的改动统计。
- 如果一个项目的会话挂在另一个项目的代理下面，这个项目会显示一行指引（“2 个会话在 acme-web · Ship the checkout redesign”）。点它会跳到那个代理的行并短暂高亮；点它的箭头可以展开列出这些会话。
- 没有任何代理认领的空工作区，会收进项目末尾的“空闲工作区”分组，分组的展开状态会被记住。
- worktree 徽标显示每个会话所在的 `git worktree` 和分支，每个 worktree 对应一种颜色。Paseo 默认侧边栏也可以从它的“显示”菜单打开这个徽标。
- 拖动项目和会话即可设置自己的顺序，所有客户端都会按这个顺序显示；之后新增的项目排在最后。在手机上，请改为长按项目标题。
- 重命名一行时，名字会同时写成工作区的 Paseo 标题和代理名，所以 Paseo 的标签页也一致。其他主机上的代理保留原名（只有插件所在主机能改代理名）。Custom Title 插件写入 AI 标题时，该行的代理也会改成这个名字。
- 下面有内容的行带一个胶囊，例如“● 2 / 27”：下级会话和代理自己的后台任务合在一起计数，几个在运行（或等待确认）、一共几个。折叠时，有等待确认或失败会变黄或变红，行下面列出最常用的分支。点胶囊折叠或展开这一行；行首始终是提供方的图标。
- 代理在自己会话里运行的工作（提供方子代理、shell、monitor、heartbeat）显示在行下面。没有下级会话的行上，有工作在跑时默认展开，只有等待中的 heartbeat 时默认折叠；两次运行之间的 heartbeat 不再显示转圈。
- 鼠标悬停时行上显示哪些按钮可以在插件设置里选：在当前层级置顶、在分屏中打开、重命名、AI 重命名、复制引用、复制路径和归档。悬停时行的图钉会并入按钮组，点一下即可取消置顶。
- “在当前层级置顶”把一行排到同级最前面（灰色图钉）；“置顶到顶部”把它放进置顶区（强调色图钉）。项目的顶层行置顶到顶部后只在置顶区显示，下级会话仍留在父会话下面。置顶行和树里是同样的行，包括下级会话，并且可以单独折叠。
- 归档一行只归档代理，工作区保留。“清理 worktree”会在确认后移除工作区及其 worktree 文件夹；其中有东西在运行时不可用。
- “隐藏”只让树状侧栏不再显示某个项目，可在“已隐藏的项目”中恢复，Paseo 里什么都不变。“从 Paseo 移除”（仅限插件所在主机的项目）会归档项目的会话（运行中的会停止）、关闭终端，并从 Paseo 中移除这个项目；磁盘上的文件夹和文件保留。
- 不属于任何项目的聊天放在固定于底部的“通用”分组中。在网页和桌面端，折叠的行和分组在重新加载后保持折叠。

## 分屏

“分屏”屏幕把多个代理的聊天并排放在一起，可以跨项目。从侧边栏拖出一个会话即可添加，也可以使用命令中心。在手机上，请使用长按菜单。

- 父代理和它的子代理会保持在一起，并使用同一种颜色。
- 每个活动分屏都有自己的消息输入框。消息会加入代理当前的轮次；会话变为只读后，分屏仍保留聊天记录。分屏会显示是谁给子代理下达了指令；代理需要权限确认时，会链接到 Paseo 中原来的聊天。
- 可以调整分屏的顺序和宽度；同时打开的分屏数量没有固定上限。

## 其他账号的用量

Paseo 的用量面板涵盖你的默认 Claude 和 Codex 账号。对于每个配置为 Paseo 提供方的其他账号，树状侧栏会增加一张卡片，例如一个扩展 `claude` 并使用自己的 `CLAUDE_CONFIG_DIR` 的自定义提供方。Claude 配置和 Codex 配置这两个用量来源会保留已配置的配置名称。卡片显示套餐、5 小时额度、每周额度和按模型划分的额度及其重置时间，以及本地统计的 token 总量。在 Paseo 0.17.1 上，额度窗口长度和观测时间也会用于 Paseo 的用量预测。更多细节见[用量监控说明](docs/usage-monitor.md)。

## MCP 与插件工具箱

在代理聊天中，`/mcp` 和 `/plugins` 会打开全屏界面，取代各提供方自带的同名命令。命令中心中有相同的入口。

- `/mcp` 可以列出、添加和移除 Claude Code、Codex 和 Antigravity 的 MCP 服务器。对于需要登录的服务器，它会显示如何通过对应的 CLI 登录。
- `/plugins` 按配置管理 Claude Code、Codex 和 Antigravity 的插件。Claude Code 和 Codex 有可搜索的目录和已安装列表。Claude Code 还支持启用、禁用和更新插件，Antigravity 支持启用和禁用。Antigravity 可以从 GitHub URL 或本地文件夹安装，Claude Code 可以从尚未添加的市场安装。
- Paseo 标签页会引导你前往所选主机的“设置 → 插件”，由 Paseo 自己负责浏览、安装和更新插件。
- 每个账号是一个独立的配置（profile），一次更改可以在多个配置上运行。每一项更改都会先请你确认。插件和市场的更改以及添加 MCP 服务器时，还会显示每个配置要执行的完整命令、来源和所有警告；移除 MCP 服务器时只显示警告，不显示命令。

## 设置

需要 Paseo 0.16.1 或更高版本。只有代理树需要手动启用（见上文）；分屏、用量卡片和工具箱无需额外设置即可使用。

- 工具箱使用守护进程所在主机上已安装的 CLI：`claude`、`codex` 和 `agy`。缺少的 CLI 会显示为未安装。
- worktree 徽标需要守护进程所在主机上有 `git`，没有时不显示徽标。
- 用量卡片要求其他账号已配置为 Paseo 提供方并已登录。
- 树状侧栏和 Atrium 不能同时启用：两者注册了同一个用量来源。要切换，先安装树状侧栏并把它选为侧边栏视图，再停用 Atrium。

侧边栏、分屏和工具箱提供英语、韩语、日语、简体中文、西班牙语、法语、葡萄牙语（巴西）、俄语和阿拉伯语，随应用语言显示。

## 数据访问与限制

树状侧栏运行在守护进程所在的主机上，使用你的用户权限。它不会向作者发送任何数据，也不收集遥测数据。账号邮箱会显示在用量卡片和工具箱中。MCP 的环境变量值和请求头不会发送给应用，工具箱还会对命令输出中出现的令牌和其他机密信息做遮盖处理。

**插件发出的网络请求**

- 每个其他 Claude 账号的 OAuth 令牌会发送到 `https://api.anthropic.com/api/oauth/usage` 以读取其额度，每个账号每分钟最多一次。重定向会被拒绝，令牌不会被记录日志、存储或返回给应用。
- 分屏通过 Paseo 守护进程读取时间线和父子关系。`chat.send` RPC 把消息文本以及主机和代理 ID 传给守护进程。它会先核对目标主机、代理、工作区和项目，再通过 Paseo 的代理 API 发送文本。在服务器端，分屏发送只包含文本，并加入代理当前的轮次。

**在守护进程所在主机上运行的命令**（独立进程，不经过 shell，每个名称、来源和选项值都作为单独的参数传递）

- 各配置自己的 CLI，使用该配置的环境：`claude`（`auth status`、`mcp`、`plugin`、`plugin marketplace`）、`codex`（`login status`、`mcp`、`plugin`、`plugin marketplace`）和 `agy`（`--version`、`plugin`）。列表查询在打开屏幕时运行；更改仅在你确认后运行。这些 CLI 可能会访问它们自己的服务，例如检查 MCP 服务器或下载插件。
- 插件更改：`claude plugin install`、`uninstall`、`enable`、`disable` 和 `update`（用 `-s` 指定范围；市场尚未添加时用 `--marketplace`），以及 `claude plugin marketplace add`、`remove` 和 `update`；`codex plugin add` 和 `remove`，以及 `codex plugin marketplace add`、`remove` 和 `upgrade`；`agy plugin install`、`uninstall`、`enable` 和 `disable`。
- 作用于本守护进程 home 的 Paseo CLI（`--home` 取自 `PASEO_HOME`）：重命名一行或收到 AI 标题时运行 `agent update --name`，仅在你确认“从 Paseo 移除”之后运行 `project delete`。
- 在每个会话的文件夹中运行只读的 `git`（`rev-parse`、`worktree list`、`symbolic-ref`、`for-each-ref`），用于 worktree 徽标和默认分支。它针对会话所在的文件夹运行，不受为守护进程设置的 `GIT_DIR` 等类似变量影响，每个文件夹的结果会复用几秒钟。
- 在 macOS 上，使用 `/usr/bin/security find-generic-password` 从钥匙串读取其他 Claude 账号的登录信息。

**读取的文件**

- `~/.paseo/config.json`（或 `$PASEO_HOME/config.json`），用于查找已配置的提供方。当守护进程 API 无法提供主机 ID 时，树状侧栏会读取 `$PASEO_HOME/server-id`，用于 worktree 徽标、项目显示状态的更改和分屏消息。
- Claude 账号状态来自配置目录中的 `.claude.json`；未设置配置目录时回退到 `~/.claude.json`。树状侧栏读取 `oauthAccount` 获取邮箱、组织和套餐信息，并把 `accountUuid` 与 `organizationUuid` 一起哈希，用于识别重复账号。对于其他账号，它读取 `projects/` 下会话日志中的 token 数量，以及在非 macOS 系统上凭据目录中 `.credentials.json` 里的 OAuth 登录信息。
- Codex 账号状态来自每个配置目录中的 `auth.json`。树状侧栏在本地解码令牌声明以获取邮箱和套餐。为识别重复账号，它把 `tokens.account_id`（或 ID 令牌中的 `chatgpt_account_id`）与 ID 令牌中的 `chatgpt_user_id`（或 `sub`）一起哈希。这两个 `chatgpt_*` 字段来自 ID 令牌的 `https://api.openai.com/auth` 声明。对于其他账号，它读取 `sessions/` 下日志中的 token 数量和额度快照。
- 工具箱，Claude Code：该配置的配置目录中的 `.claude.json`（或 `~/.claude.json`）和聊天文件夹中的 `.mcp.json`（仅读取 MCP 名称）；配置目录中的 `plugins/known_marketplaces.json`，以及每个已添加市场的 `.claude-plugin/marketplace.json`（插件名称、版本、作者、主页、类别、许可证）。
- 工具箱，Codex：聊天文件夹中的 `.codex/config.toml`（仅读取名称）。
- 工具箱，Antigravity：`~/.gemini/antigravity-cli/settings.json` 以及下文列出的两个 `mcp_config.json` 文件。

**写入的文件**

- `~/.paseo/tree-sidebar/project-order.json`（或 `$PASEO_HOME` 下的对应位置），保存项目和会话的顺序，以及 `hiddenProjects`（主机和项目 ID 的列表）。如果它尚不存在，会把同一守护进程 home 下旧名字保存的副本（先找 `atrium/`，再找 `nested-agents/`）复制过来一次；旧文件保留不动。
- `~/.paseo/tree-sidebar/sidebar-state.json`（或 `$PASEO_HOME` 下的对应位置），保存哪些行和项目折叠或展开、在当前层级置顶的行，以及置顶到顶部的行（agent 引用：主机和 agent ID）。0.8.1 及更早版本保存在 agent 元数据中的顶部置顶（`tree-sidebar.pinnedAt` 或 `atrium.pinnedAt`）会一次性迁移到这里，之后从这些 agent 上删除该键。
- 网页和 Electron 用本地存储保存折叠的侧边栏行、打开的分屏和分屏宽度。
- `~/.paseo-chat` 文件夹，用于“通用”聊天。
- Antigravity 的 `~/.gemini/config/mcp_config.json` 或 `<project>/.agents/mcp_config.json`，仅在你添加或移除 Antigravity MCP 服务器时写入。

**确认插件更改时由各 CLI 写入的文件**（树状侧栏不会编辑这些文件）

- Claude Code：user 范围会修改该配置的配置目录中的 `settings.json`，project 范围会修改聊天文件夹中的 `.claude/settings.json`，local 范围会修改其 `.claude/settings.local.json`。从尚未添加的市场安装时，还会把该市场添加到该配置的用户设置中。插件文件存放在该配置的配置目录下的 `plugins` 中。
- Codex 和 Antigravity 将插件存放在各自的位置。

**安全措施与限制**

- 工具箱按接受该来源的提供方校验来源。它会检查市场名称、GitHub URL 和已存在的本地目录等来源格式，并在显示的 URL 和命令输出中遮盖凭据。
- 用量发现会把其他配置与默认的以及守护进程配置的 Claude 和 Codex home 比较。相同的 home 和哈希后相同的账号身份会合并。缺少身份字段时，以配置目录为准。原始账号 ID 和 Codex 令牌留在守护进程所在主机上。
- Claude 的额度来自 Anthropic 的用量接口；使用 API 密钥、自定义 base URL、Bedrock、Vertex 或 Foundry 的账号不显示额度，登录过期时会显示 Paseo 的重新登录提示。
- Codex 的额度来自本地会话日志中最新的快照，并显示其记录时间；数据可能已过时，超过重置时间的窗口显示为 0%。
- 分屏显示插件所在主机上的代理。其他主机上的代理会改为在 Paseo 中打开。
- Codex 的 MCP 服务器只有 user 范围。登录 MCP 服务器需要在 CLI 中完成；工具箱会显示相应的命令或步骤。Antigravity 的插件需要在 Antigravity 中浏览。
