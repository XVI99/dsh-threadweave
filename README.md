# ThreadWeave · 0.1.0-beta.4

ThreadWeave（会话织图）是 DeepSeek Harness（DSH）的会话地图插件。它把同一工作区里的对话、追问和分支放在一张可拖动、可缩放的画布上，也可以随时回到 DSH 原生对话。

**会话织图基于 [liangmianya/dsh-synapse](https://github.com/liangmianya/dsh-synapse) 0.5.13 二次开发，由本仓库独立维护，并非上游官方发布。** 原项目的版权声明和 MIT 许可证保留不变。

[中文指南](docs/zh-CN/README.md) · [English guide](docs/en/README.md) · [Architecture](docs/architecture.md) · [Development](docs/development.md)

## 安装

- 最低测试版本：DeepSeek Harness `0.2.2-rc.5`；需要 Node.js `>= 22.19.0`。
- 包名：`dsh-threadweave`；插件入口 ID：`threadweave`。此 beta 未发布到 npm。

在 DSH 桌面 App 打开「插件 → 添加插件」，输入 `github:XVI99/dsh-threadweave`。安装后点顶部的「会话地图」；如果 DSH 显示需要重启，按提示重启。

用命令行运行 `dsh web` 的用户可以执行 `dsh plugin --profile web add github:XVI99/dsh-threadweave`，把 `web` 换成实际使用的 profile。桌面命令行与本地目录安装见[中文指南](docs/zh-CN/README.md#安装)。

**同一个 profile 只装 ThreadWeave 或上游 Synapse 中的一个。** 两者的界面入口和路由有重叠。

## 在地图上继续对话

- 聚焦单个会话及其派生分支，或折叠暂时不看的后续卡片。每条分支沿一行向右排布；需要腾位置时，整行避让其他分支和手动拖放的卡片。自动整理不改变手动位置、画布视角或 DSH 会话历史。
- 单击卡片打开阅读面板，直接定位到该轮提问，并高亮提问和回答。上下滚动可读前后的消息，也可直接跳到开头或最新消息。不指定卡片打开会话时，默认显示最新消息。
- 运行中的会话用雾蓝色标记当前卡片，并显示「运行中」。DSH 发出需要你作答的交互式提问时，改用暖黄色的「等待你回答」。点击「等待你回答」可回到原生对话作答；普通回复里的问句不会触发。
- 画布卡片在后台加载，不弹出进度提示打断阅读；正文加载失败时仍可重试。
- 把一张已有回答的卡片拖到另一张上，目标会立即出现紫色高亮；停留约 0.75 秒，再按提示松手即可打开合并草稿。新会话记录两张来源卡，只带入一份能确认相同的原始问答；再次合并也可沿已记录的来源去重。不自动摘要，也不会复制图片、文件内容和工具记录。「断开连线」只移除当前浏览器里的地图连线，不会删除会话或撤回已带入的上下文。

## 上游与许可 / Upstream and license

ThreadWeave 是 [liangmianya/dsh-synapse](https://github.com/liangmianya/dsh-synapse) `v0.5.13` 的独立下游分支，基于提交 [`2c84823483ffbc869761a9a8ad1504e10b1421d7`](https://github.com/liangmianya/dsh-synapse/commit/2c84823483ffbc869761a9a8ad1504e10b1421d7)。原项目由上游作者开发，ThreadWeave 不是上游发布。

ThreadWeave is an independent downstream fork; credit for the original project belongs to its upstream authors. The original [MIT license](LICENSE) is unchanged.
