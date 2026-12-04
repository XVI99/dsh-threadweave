# ThreadWeave 0.1.0-beta.4 user guide

ThreadWeave adds a session map to DeepSeek Harness (DSH). Use the canvas to retrace follow-ups, explore branches, or pick up a conversation in native DSH chat.

## Install

The minimum tested DSH version is `0.2.2-rc.5`; Node.js `>= 22.19.0` is required. The package is `dsh-threadweave` and the plugin entry ID is `threadweave`. This beta is not published to npm.

**Install either ThreadWeave or upstream Synapse in a profile, not both.** Their UI and routes overlap. If Synapse is already installed, remove it from the target profile first or use a separate profile.

In DSH Desktop, open **Plugins → Add plugin** and enter `github:XVI99/dsh-threadweave`. For the Desktop command line, open DSH Desktop at least once and use its menu to install its own `dsh` command (not the standalone Web CLI). Fully quit Desktop before running:

```sh
dsh plugin --profile desktop add github:XVI99/dsh-threadweave
```

You can also link a local checkout. Replace the example with its absolute path:

```powershell
dsh plugin --profile desktop add "link:C:\path\to\dsh-threadweave"
```

Restart the desktop app after installing into `desktop`. For command-line `dsh web`, replace `desktop` with the profile you actually use (such as `web`), restart `dsh web`, and refresh the browser.

## Read and continue conversations

1. Open a conversation in DSH or send a message in the current workspace. Click **会话地图** (Session Map) at the top; choose **对话** (Chat) to return to native chat.
2. Move cards, pan and zoom, or choose **聚焦会话** (Focus Session) to see just one session and its branches. Use a card’s `−` / `+` buttons to fold and unfold its descendants. Changing the focus keeps the current view position and zoom.
3. Click a card to open the reader at that turn’s question, with its question and answer highlighted. Scroll up or down to load surrounding messages, or use **跳到开头** (Jump to Start) or **跳到最新** (Jump to Latest). Opening a conversation without choosing a card starts at the latest messages. Open native DSH chat to view images and files.
4. Use **继续追问** (Continue) in the reader to draft a follow-up while you read. Closing the reader moves the unsent draft back to the canvas. Use **创建分支** (Create Branch) to start from the selected saved answer. An explicit model choice changes only the target session, not DSH’s global default.

Select text in an answer and choose **追问** (Follow Up) to bring it into the draft. In a wide window, drag the reader’s left edge to resize it. Press `?` on the focused canvas for shortcuts. Sidebar settings cover wheel and send behavior, reading size, themes, and quick follow-up phrases. **隐藏分支** (Hide Branch) affects the map in this browser only; DSH still owns archiving.

## Start a chat from two cards

Open the first answered card, choose **关联另一张卡** (Link Another Card), and select the second. Or drag the first card’s title over the second. The target highlights immediately; hold for about 0.75 seconds and release when the bold outline and release prompt appear.

When you send the new prompt, the text through each selected answer becomes context in the new chat. An original message reached through both sources is included only once when its identity is known. Later merges can use the saved source references to do the same. The source chats are neither changed nor replayed. Messages are not automatically summarized; images, file contents, tool calls, and tool results are not copied. If the context exceeds the length limit, the message is not sent; choose earlier cards instead.

Auto-layout places the merge card to the right of its two source cards without moving manually placed cards. Select the merge card to highlight its dashed source lines. **断开连线** (Unlink) hides the lines in this browser; it does not remove source references, delete chats, or retract context already sent.

## Uninstall

Run `remove` for the profile you installed into, then restart DSH:

```sh
dsh plugin --profile desktop remove dsh-threadweave
```

Uninstalling does not remove DSH conversations or automatically clean up ThreadWeave map data. See [Architecture](../architecture.md) for storage and runtime boundaries and the [project overview](../../README.md#上游与许可--upstream-and-license) for attribution and licensing.
