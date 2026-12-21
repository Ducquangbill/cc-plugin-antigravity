# Hướng cải tiến cho `cc-plugin-antigravity`

Ngày nghiên cứu: 2026-12-20. Môi trường kiểm chứng: `agy` 1.6.1, `claude` 2.1.346 (Claude Code), Node v26.13.1, Windows. Commit `2d33413` (working tree có thêm `AGENTS.md` và `docs/` chưa track).

## Quy ước trích dẫn

Mọi khẳng định đều ghi nguồn gốc. Các ký hiệu dưới đây là nguồn chính (primary source):

| Ký hiệu | Nguồn |
| :--- | :--- |
| `repo:<file>:<dòng>` | File trong `C:\Users\ducqu\workspace\cc-plugin-antigravity` |
| `AG-offline:<file>` | `C:\Users\ducqu\.gemini\antigravity-cli\builtin\skills\agy-customizations\SKILL.md` hoặc `...\docs\<file>.md` (tài liệu Antigravity cài sẵn trên máy) |
| `AG-live:<trang>:<dòng>` | `https://antigravity.google/docs/<trang>.md` (tải bằng HTTP GET ngày 2026-12-20; dòng tính trên bản tải về, lưu tại `scratch/ag-docs_<trang>.md` của hội thoại này). Đường dẫn được chính `antigravity_guide/SKILL.md` chỉ định làm nguồn live. |
| `CC-help` | Đầu ra `claude --help` (v2.1.346), lưu tại `scratch/claude-help.txt` |
| `CC-docs:<trang>:<dòng>` | `https://code.claude.com/docs/en/<trang>.md` (tải bằng HTTP GET ngày 2026-12-20) |
| `AGY-CLI` | Đầu ra `agy plugin --help`, `agy plugin validate --help`, `agy plugin validate . --strict` |
| `EXP-n` | Thí nghiệm do tôi chạy trên máy này, mô tả ở Phụ lục A |

Lưu ý phương pháp: công cụ `search_web` chỉ trả về bản tóm tắt thứ cấp qua redirect, nên **không dùng làm bằng chứng**. Mọi thông tin Claude Code trong báo cáo lấy từ `claude --help`, tài liệu chính thức tải trực tiếp từ `code.claude.com`, hoặc thí nghiệm chạy `claude` thật. Tất cả file đã tạo trong `scratch/` nằm ngoài repo; repo không bị sửa ngoài file báo cáo này.

---

## 1. Hiện trạng `cc-plugin-antigravity` (đã kiểm chứng từ source)

### 1.1 Cấu trúc

| Thành phần | Nội dung | Nguồn |
| :--- | :--- | :--- |
| Manifest | `name: "claude"`, `version`, `description`, `logo`, `repository`; không có `displayName`, `author`, `homepage`, `license`, `keywords`, `suggestedPrompts`, `$schema` | `repo:plugin.json:1-7` |
| Hooks | Một hook tên `claude-review-gate`, sự kiện `Stop`, mảng phẳng, `command: "node ./scripts/stop-review-gate-hook.mjs"`, `timeout: 300` | `repo:hooks.json:1-11` |
| Skills | 8 skill: `claude` (router), `claude-review`, `claude-adversarial-review`, `claude-rescue`, `claude-status`, `claude-result`, `claude-cancel`, `claude-setup`; mỗi skill chỉ chứa `SKILL.md`, không có `scripts/` hay `references/` | `repo:skills/*/SKILL.md` |
| Rules | `rules/AGENTS.md` (9 dòng): mặc định dùng Antigravity, chỉ gọi `claude-rescue` khi user yêu cầu hoặc để offload tác vụ song song cơ học | `repo:rules/AGENTS.md:1-9` |
| MCP | Không có `mcp_config.json` | `AGY-CLI` (`mcpServers 0`) |
| Subagent | Không có thư mục `agents/` | `AGY-CLI` (`agents 0`) |
| Scripts | `claude-companion.mjs` (309 dòng, CLI dispatcher), `stop-review-gate-hook.mjs` (110 dòng), `lib/{args,claude,git,jobs,render}.mjs` | `repo:scripts/` |
| Prompts / schema | `prompts/{review,adversarial-review,stop-review-gate}.md`, `schemas/review-output.schema.json` | `repo:prompts/`, `repo:schemas/` |
| Tests | 5 file (`args`, `claude`, `git`, `hook`, `jobs`), 7 test; chạy `npm test` pass 7/7 | `repo:tests/*.test.mjs`, kết quả chạy `npm test` ngày 2026-12-20 |

`agy plugin validate . --strict` báo: `skills 8 · agents 0 · rules 1 · hooks 1 · mcpServers 0` kèm 1 warning `AGENTS.md: never loaded: plugins load rules only from rules/` (`AGY-CLI`). Warning này do `AGENTS.md` ở root repo (file dành cho contributor, chưa commit) gây ra, và làm `--strict` thất bại trên working tree hiện tại. Bản commit (URL GitHub mà `repo:README.md:28` dùng) không có file này nên không bị.

### 1.2 Luồng thực thi

1. Agent kích hoạt skill (qua mô tả hoặc `/claude-*`), skill hướng dẫn agent chạy `node "<plugin_root>/scripts/claude-companion.mjs" <cmd>` trong workspace (`repo:skills/claude/SKILL.md:24-32`). `<plugin_root>` là "hai thư mục phía trên `SKILL.md`".
2. `claude-companion.mjs` parse flag (`lib/args.mjs`), thu thập diff (`lib/git.mjs`), dựng job JSON, rồi gọi `runClaude` (`repo:scripts/lib/claude.mjs:165-207`).
3. `runClaude` spawn `claude -p --output-format json [--model --effort --permission-mode --disallowedTools --json-schema --resume --max-budget-usd]`, đưa prompt qua stdin, parse một envelope JSON (`repo:scripts/lib/claude.mjs:65-160`).
4. `--background` spawn tiến trình detached `node claude-companion.mjs __worker <id>`; trạng thái job lưu trong `os.tmpdir()/cc-plugin-antigravity/<sha256(cwd)[:12]>/` (`repo:scripts/lib/jobs.mjs:7-17,103-113`).
5. Stop hook (tắt mặc định) đọc `config.json` trong cùng state dir; nếu bật và có thay đổi git thì chạy `claude` ở `plan` mode với prompt `stop-review-gate.md`, nhận dòng đầu `ALLOW:`/`BLOCK:`; `BLOCK` → `{decision:"continue", reason}` (`repo:scripts/stop-review-gate-hook.mjs:37-103`). Fail-open mọi lỗi (`:87-90,99-102`).

### 1.3 Điểm mạnh cần giữ

- `--end-of-options` khi verify `--base` ngăn option injection (`repo:scripts/lib/git.mjs:43`); regex whitelist cho job ID (`repo:scripts/lib/jobs.mjs:41`).
- Ghi file nguyên tử (tmp + rename) cho job/config (`repo:scripts/lib/jobs.mjs:34-36,54-56`).
- Hook đúng hợp đồng Antigravity: `Stop` dùng mảng phẳng, kiểm tra `continuationActive` và `terminationReason`, exit 0 với JSON, fail-open (`AG-offline:hooks.md` mục "Stop Contract", "Error Handling"; `AG-live:build-plugins:480-521`).
- Enum `effort` và `permission-mode` khớp `claude --help` (`repo:scripts/lib/claude.mjs:3-10` so với `CC-help` `--effort`, `--permission-mode`).

---

## 2. Gap analysis: nền tảng plugin Antigravity và những gì plugin đang dùng

| Tính năng nền tảng | Tài liệu | Plugin hiện dùng? | Nhận xét |
| :--- | :--- | :--- | :--- |
| Manifest: `displayName`, `author`, `homepage`, `license`, `keywords`, `suggestedPrompts` (tối đa 3), `$schema` | `AG-live:build-plugins:138-155` | Không | Chỉ ảnh hưởng UX/Marketplace, không ảnh hưởng chạy. `suggestedPrompts` tạo chip khởi động nhanh trên trang plugin (`AG-live:plugins` mục "Starter prompts and skills"). |
| Quy tắc đặt tên Marketplace: `name`/`displayName` không bắt đầu bằng `Claude`, `Gemini`, `Antigravity`, `Cursor` | `AG-live:build-plugins:755` (checklist "Plugin naming & branding") | Vi phạm nếu publish: `name: "claude"` | Chỉ là rào cản nếu muốn lên Marketplace; cài từ GitHub/local không bị chặn (`AG-live:plugins`: "install plugins from a GitHub repository or local directory"). |
| Skills + slash command `/<skill-name>` | `AG-live:plugins:42`; `AG-live:skills:172,193` | Có (8 skill) | Tên skill khớp tên thư mục (yêu cầu tại `AG-live:build-plugins:315`). |
| Frontmatter `disable-model-invocation` (chỉ chạy khi user gõ `/<name>`) | `AG-live:build-plugins:316` | Không | `claude-rescue` có thể ghi file và tốn tiền nhưng mô tả lại khuyến khích agent tự gọi (`repo:skills/claude-rescue/SKILL.md:3-7`). Lưu ý: `AG-live:skills:68` chỉ liệt kê `disable-slash-command`; hai trang không thống nhất về tập frontmatter, cần xác nhận bằng `agy plugin validate` trước khi dùng. |
| Đường dẫn tương đối trong skill (`scripts/check.mjs` tương đối thư mục skill) | `AG-live:build-plugins:260`; `AG-offline:skills.md` mục "Executable Helpers" | Không | Skill hiện bắt agent tự suy ra "hai thư mục phía trên SKILL.md" (`repo:skills/*/SKILL.md`, ví dụ `claude/SKILL.md:26`). Cách được tài liệu hóa là đặt `scripts/` trong thư mục skill. |
| Subagent: `agents/<name>.md` với `subagent: true`, `mainAgent`, `model` (`inherit`/`flash_lite`/`flash`/`pro`), `tools`, `commandExecutionPolicy`, `inheritMcp`; chạy bằng `invoke_subagent`, chọn bằng `agy --agent <name>` hoặc `/agents` | `AG-live:build-plugins:404-446`; `AG-live:subagents:28-63` | Không (`agents 0`) | Cơ hội lớn nhất chưa dùng (xem D-7). |
| MCP: `mcp_config.json` với `${PLUGIN_ROOT}`, `${PLUGIN_DATA}` (thư mục ghi được, tồn tại bền vững, nằm ngoài workspace, không bị ghi đè khi cập nhật plugin) | `AG-live:build-plugins:248-281`; `AG-offline:mcp_servers.md` | Không | Tool có kiểu (typed) thay cho "agent tự ghép lệnh shell + tự tìm plugin root". |
| Biến môi trường `PLUGIN_ROOT`, `PLUGIN_DATA` cho **hook** | `AG-offline:hooks.md` mục "Hook Handler Fields"; `AG-live:build-plugins:263` | Không | Plugin lưu state ở `os.tmpdir()` (`repo:scripts/lib/jobs.mjs:14`). Tài liệu chỉ nói `PLUGIN_ROOT`/`PLUGIN_DATA` được export cho hook và MCP server, **không** nói cho lệnh do skill chạy. Hệ quả thiết kế ở D-4. |
| Hook sự kiện: `SessionStart`, `PreToolUse`, `PostToolUse`, `PreInvocation`, `PostInvocation`, `Stop` | `AG-offline:hooks.md` bảng "Supported Event Types"; `AG-live:hooks:120-131` | Chỉ `Stop` | `PostToolUse` (matcher theo tên tool) dùng được để đánh dấu "turn này đã sửa file" (D-3). |
| Trường payload `Stop`: `fullyIdle`, `executionNum`, `transcriptPath`, `rootConversationId` | `AG-live:hooks:546-570`; `AG-live:hooks:237-260` | Dùng `continuationActive`, `terminationReason`, `cwd`, `lastUserInput`; **không** dùng `fullyIdle`, `transcriptPath`, `rootConversationId` | `fullyIdle=false` nghĩa là còn tác vụ nền chạy; gate vẫn review lúc đó (`repo:scripts/stop-review-gate-hook.mjs:37-68`). |
| Hook chỉ có `type: "command"`, chạy qua `sh -c` (Unix) hoặc `cmd.exe` (Windows); mặc định `timeout` 30 s; cwd = thư mục `hooks.json`; lỗi/timeout/JSON sai → fail-open | `AG-offline:hooks.md` mục "Hook Handler Fields", "Error Handling", "Current Limitations"; `AG-live:hooks:208-231` | Tuân thủ (`node ./scripts/...`, `timeout: 300`) | Đúng khuyến nghị cross-platform của `AG-live:hooks:218`. |
| `agy plugin validate --strict` / `--json` | `AGY-CLI`; `AG-live:build-plugins:674-742` | README gợi ý `--strict` (`repo:README.md:28`); không có CI | `AG-live:build-plugins:701-742` nói rõ với repo đa công cụ nên bỏ `--strict` hoặc lọc `AGENTS.md` qua `--json` + `jq`. Repo có `AGENTS.md` ở root nên rơi đúng tình huống này. |
| Rule: chỉ nạp từ `rules/`; giới hạn 24 KB/file, ngân sách 20 000 token | `AG-offline:rules.md` mục "Size Limits"; `AGY-CLI` | Có (`rules/AGENTS.md` 526 byte) | Không có vấn đề kích thước. |
| Cấu hình cài đặt người dùng cho plugin qua `variables` | `AG-live:plugins` ("API keys and configuration variables"); `AG-live:build-plugins:256,713` | Không | Chỉ khai báo được trong `mcpServers.<server>.variables`; chỉ liên quan nếu thêm MCP server. |
| Sidecar | `AG-live:build-plugins:522` | Không | Chỉ App, chỉ plugin global; không phù hợp. |
| Windows/cross-platform | `AG-live:hooks:218` | Một phần | Xem mục 4 (F-4, F-5). |

---

## 3. Gap analysis: khả năng Claude Code CLI và phần plugin dùng

Nguồn đối chiếu: `claude --help` (v2.1.346) và `CC-docs:cli-reference`, `CC-docs:headless`.

### 3.1 Cờ đang dùng

`-p`, `--output-format json`, `--model`, `--effort`, `--permission-mode`, `--disallowedTools`, `--json-schema`, `--resume`, `--max-budget-usd` (`repo:scripts/lib/claude.mjs:65-107`). Phụ trợ: `claude --version`, `claude auth status` (`:35-52`). Toàn bộ danh sách khớp `CC-help`.

### 3.2 Cờ/lệnh Claude Code chưa dùng và liên quan tới plugin

| Khả năng | Nguồn | Giá trị cho plugin |
| :--- | :--- | :--- |
| `--output-format stream-json` (+ `--verbose`, `--include-partial-messages`, `--include-hook-events`) | `CC-help`; `CC-docs:cli-reference:112-114`; `CC-docs:headless:226-239` | Tiến độ trực tiếp cho `/claude status`; giữ được kết quả một phần khi `cancel`. Hiện `cancel` mất toàn bộ đầu ra (`repo:scripts/lib/jobs.mjs:140-144`). |
| `--session-id <uuid>` | `CC-help`; `CC-docs:cli-reference:141` | Gán trước session ID khi tạo job, nên job bị hủy/thất bại vẫn `claude --resume` được. Hiện `sessionId` chỉ có sau khi `claude` kết thúc (`repo:scripts/claude-companion.mjs:77`). |
| `--name`/`-n` | `CC-docs:cli-reference:122` | Gắn nhãn `agy:<jobId>` để user `claude --resume <name>` thay vì UUID. |
| `--fork-session` | `CC-help`; `CC-docs:cli-reference:106` | `rescue --resume` mà không ghi đè session gốc. |
| `--no-session-persistence` (chỉ `-p`) | `CC-docs:cli-reference:124` | Gate Stop không cần lưu session; hiện mỗi lần gate tạo một session trong `~/.claude/projects` (không dùng cờ này: `repo:scripts/stop-review-gate-hook.mjs:79-84`). |
| `--max-turns` | `CC-docs:cli-reference:118` | Trần số vòng cho gate/review; hiện không có (`repo:scripts/lib/claude.mjs:65-107`). |
| `--allowedTools` | `CC-help`; `CC-docs:headless:341-356` | Tài liệu: ở `acceptEdits`, lệnh shell ngoài tập read-only "still need an `--allowedTools` entry or a `permissions.allow` rule" (`CC-docs:headless:356`). Plugin mặc định `rescue` ở `acceptEdits` (`repo:scripts/claude-companion.mjs:277`) và không cho truyền `--allowedTools`, nên tác vụ kiểu "investigate why the integration tests fail" (`repo:README.md:40`) khó chạy được test. Cần kiểm chứng thực tế (chưa chạy, vì sẽ sửa file). |
| `--permission-prompts none` (v2.1.259+) | `CC-help`; `CC-docs:cli-reference:128`; `CC-docs:headless:366-386` | Chạy không giám sát: mọi thứ cần hỏi quyền bị từ chối thay vì chờ host. `checkClaudeSetup` đã lấy `version` nhưng không dùng để kiểm cờ (`repo:scripts/lib/claude.mjs:32-61`). |
| `--bare` | `CC-help`; `CC-docs:headless:43-61` | Bỏ qua hook/skill/MCP/CLAUDE.md, khởi động nhanh. **Nhưng** "Anthropic auth is strictly ANTHROPIC_API_KEY or apiKeyHelper (OAuth and keychain are never read)" (`CC-help`); máy này dùng `authMethod: oauth_token` (`claude auth status`), nên không dùng được. |
| `--setting-sources`, `--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections`, `--safe-mode` | `CC-help` | Giảm bề mặt/ngữ cảnh cho phiên review; xem D-6 và EXP-3, EXP-4. |
| `--append-system-prompt`, `--system-prompt` | `CC-docs:cli-reference:81,145`; `CC-docs:headless:412-416` | Đưa chỉ dẫn review vào system prompt thay vì trộn vào user prompt cùng diff. |
| `--agents <json>`, `--agent` | `CC-help` | Định nghĩa sẵn subagent review cho Claude. Chưa cần thiết. |
| `--worktree`/`-w` | `CC-docs:cli-reference:154` | Chạy `rescue` ghi file trong git worktree cô lập thay vì sửa trực tiếp cây làm việc. |
| `--fallback-model` | `CC-help`; `CC-docs:cli-reference:105` | Chống lỗi quá tải/model ngừng. |
| `--bg`/`--background`, `claude agents [--json]`, `claude logs`, `claude attach`, `claude stop`, `claude rm` | `CC-help`; `CC-docs:cli-reference:87` | Hạ tầng job nền gốc của Claude Code, trùng chức năng với job store tự viết (`repo:scripts/lib/jobs.mjs`). **Không** kết hợp được với `-p` (`CC-docs:cli-reference:87`), nên đổi sang `--bg` làm mất envelope JSON (cost, `structured_output`). |
| `claude ultrareview [target] [--json] [--timeout]` | `CC-help`; `CC-docs:cli-reference:60` | Review multi-agent chạy trên cloud, in findings ra stdout. Là backend thay thế cho `/claude review`; chi phí/điều kiện tài khoản chưa kiểm chứng. |
| Trường envelope `json`: `terminal_reason`, `subtype`, `errors[]`, `permission_denials`, `modelUsage`, `num_turns`, `api_error_status` | EXP-1, EXP-2 (đầu ra thật); `CC-docs:headless:193` cho `is_error`/`subtype` | Plugin chỉ đọc `result`, `session_id`, `structured_output`, `is_error`, `total_cost_usd`, `duration_ms` (`repo:scripts/lib/claude.mjs:150-159`). Bỏ sót `errors[]` làm lỗi "hết ngân sách" mất thông điệp thật (F-2). |

### 3.3 Hành vi Claude Code mà plugin cần tính tới

- Không có `--bare`, `claude -p` **chạy hook trong `.claude/settings.json` và kết nối MCP trong `.mcp.json` của repo đang review**, ngay cả với thư mục chưa trust, không hiện hộp thoại (`CC-docs:headless:51`; `CC-help` mô tả `-p`: "The workspace trust dialog is skipped"). Với `/claude review --base <nhánh PR lạ>` đây là rủi ro bảo mật thực.
- `--json-schema` kiểm tra schema bằng validator; schema sai → thoát với `Error: --json-schema is not a valid JSON Schema` (`CC-docs:headless:205`). Thiếu structured output thì phản hồi không có `structured_output` (`CC-docs:headless:207`).
- Khi `is_error=true`, `subtype` vẫn có thể là `"success"` (`CC-docs:headless:193`). Phải kiểm `is_error` trước khi dùng `result`; plugin đã làm (`repo:scripts/lib/claude.mjs:187`).

---

## 4. Vấn đề cụ thể và điểm ma sát trong code hiện tại

Mức độ: **Sev-A** = chức năng cốt lõi hỏng; **Sev-B** = sai lệch/mất dữ liệu/chi phí/bảo mật có điều kiện; **Sev-C** = nhỏ.

### F-1 (Sev-A) `review` và `adversarial-review` thất bại với `claude` 2.1.346 do `$schema`

- Bằng chứng: `repo:schemas/review-output.schema.json:2` khai báo `"$schema": "https://json-schema.org/draft/2020-12/schema"`. `claude` hiện tại từ chối: `Error: --json-schema is not a valid JSON Schema: no schema with key or ref "https://json-schema.org/draft/2020-12/schema"` (EXP-1).
- Chạy end-to-end thật `node scripts/claude-companion.mjs review` trên repo tạm có diff 1 dòng → `Job ... — failed`, `Error: Error: --json-schema is not a valid JSON Schema ...`, exit 1 (EXP-2).
- Bỏ khóa `$schema` thì cùng lệnh thành công và trả `structured_output` đúng schema (EXP-3).
- Vì sao test không bắt được: `tests/jobs.test.mjs` chỉ chạy `rescue` với fake `claude` không validate schema; không có test nào đi qua nhánh `review` + `--json-schema` (`repo:tests/jobs.test.mjs` toàn bộ; `repo:tests/claude.test.mjs` chỉ kiểm `buildClaudeArgs` không truyền `jsonSchema`).
- Thông điệp lỗi bị bọc đôi ("Error: Error: ...") do `console.error`/`renderJobResult` thêm tiền tố (`repo:scripts/lib/render.mjs:60`) trong khi `err.message` đã có `Error:` từ claude (Sev-C).

### F-2 (Sev-B) Mất thông điệp lỗi thật từ envelope

- `repo:scripts/lib/claude.mjs:188`: `errMsg = parsed.result || stderr.trim() || "claude exited with code N"`.
- Khi vượt ngân sách, envelope có `is_error:true`, `subtype:"error_max_budget_usd"`, `errors:["Reached maximum budget ($0.1)"]`, `terminal_reason:"budget_exhausted"` nhưng **không có** `result` (EXP-4). Kết quả: user chỉ thấy `claude exited with code 1`.
- `parseClaudeJsonOutput` không đọc `errors`, `subtype`, `terminal_reason`, `permission_denials` (`repo:scripts/lib/claude.mjs:150-159`).

### F-3 (Sev-B) `--resume` bị parse sai ngay trên ví dụ trong README

- `repo:scripts/lib/args.mjs:39-47`: token sau `--resume` được coi là session ID nếu khớp `/^[a-zA-Z0-9_-]{4,}$/`.
- `repo:README.md:41`: `/claude rescue --resume apply the top fix from the last run` → thực tế parse ra `resume: "apply"`, positional `["the","top","fix",...]` (EXP-5). Claude sẽ nhận `--resume apply` và lỗi, hoặc mất chữ "apply" khỏi task.
- Session ID của Claude Code là UUID (`--session-id` "must be a valid UUID", `CC-help`); regex nên khớp UUID.
- Test hiện tại né lỗi: `tests/args.test.mjs` dùng `sess_12345`; `tests/jobs.test.mjs` truyền `"follow up"` thành **một** argv có khoảng trắng (không khớp regex) nên nhánh ID không bị kích hoạt.

### F-4 (Sev-B) Windows: không chạy được khi `claude` là shim `.cmd`; và `shell: true` nối chuỗi không escape

- `resolveClaudeBin` mặc định `"claude"` (`repo:scripts/lib/claude.mjs:13-15`); chỉ bật `shell` khi chuỗi `bin` kết thúc `.cmd/.bat` (`:20`). Với bin `"claude"` không có đuôi, `spawn("claude")` không dùng shell.
- Thực nghiệm: trên Windows, Node `spawnSync("foo")` với `foo.cmd` trong `PATH` trả `ENOENT` (EXP-6). Máy này có `claude.exe` native (`C:\Users\ducqu\.local\bin\claude.exe`) nên không lộ; bản cài kiểu shim `.cmd` (npm) sẽ gặp `Failed to start "claude"`. (Khẳng định "cài npm tạo `.cmd`" chưa kiểm chứng trên máy này; EXP-6 chỉ chứng minh hành vi Node với `.cmd`.)
- Khi `CLAUDE_BIN` là `.cmd`, Node in `DEP0190`: "arguments are not escaped, only concatenated" (EXP-6). Các giá trị do người dùng/agent cung cấp (`--model`, `--resume`, `--disallowedTools`, `--max-budget-usd`) đi thẳng vào dòng lệnh `cmd.exe`: nguy cơ chèn lệnh (ví dụ `--model "x & ..."`). `args.mjs` không validate `--model`.
- `--json-schema` truyền JSON qua argv (`repo:scripts/lib/claude.mjs:99-101`), nhánh `.cmd` + `shell:true` chưa có test.

### F-5 (Sev-B) State nằm trong `os.tmpdir()` và khóa theo `cwd` gọi lệnh

- `repo:scripts/lib/jobs.mjs:12-14`: thư mục state = `os.tmpdir()/cc-plugin-antigravity/sha256(lowercase(path.resolve(cwd)))[:12]`.
  - Hệ điều hành/Storage Sense có thể dọn `%TEMP%`/`/tmp`; cấu hình `stopReviewGate` bật xong có thể **tự tắt** mà không báo (`repo:scripts/lib/jobs.mjs:19-29` trả mặc định `false` khi thiếu file).
  - `toLowerCase()` gộp hai thư mục khác nhau chỉ khác hoa/thường trên hệ thống phân biệt hoa thường.
  - Khóa theo `cwd` truyền vào, không theo git root: `review` lưu job dưới `cwd` gọi lệnh dù `job.cwd = ctx.root` (`repo:scripts/claude-companion.mjs:151,240`). Chạy `/claude status` từ thư mục con khác sẽ thấy danh sách rỗng; bật gate ở thư mục con thì hook (nhận `cwd` của agent) có thể tra cứu key khác.
- `job.prompt` (chứa toàn bộ diff, tới 120 000 ký tự: `repo:scripts/lib/git.mjs:3,72-76`) và `result` được ghi nguyên văn dạng JSON không mã hóa vào temp, không có chính sách xóa/giới hạn số job (`listJobs` chỉ cắt khi hiển thị 15 dòng: `repo:scripts/lib/render.mjs:80`). Mã nguồn riêng tư tích tụ trong `%TEMP%`.
- Tài liệu Antigravity có sẵn nơi lưu đúng mục đích: `PLUGIN_DATA` ("persistent, writable data directory created for the plugin outside your workspace", `AG-live:build-plugins:250-256`). Hạn chế: chỉ được đảm bảo export cho hook/MCP (`AG-offline:hooks.md`; `AG-live:build-plugins:263`), không cho lệnh do skill chạy → companion (chạy bởi skill) không đọc được biến này theo tài liệu.

### F-6 (Sev-B) Stop gate: chi phí, phạm vi và vòng đời

- Gate review **toàn bộ** thay đổi chưa commit mỗi lần agent kết thúc một turn, kể cả turn chỉ trả lời câu hỏi (`repo:scripts/stop-review-gate-hook.mjs:59-68`; hook không biết turn này có sửa file hay không). Cùng một diff cũ bị review lặp lại ở các turn sau.
- Chi phí đo thật: một review 1 dòng diff tốn ~$0.05 đến ~$0.15 (EXP-3, EXP-7, EXP-8). Gate không đặt `--max-budget-usd`, `--max-turns` (`repo:scripts/stop-review-gate-hook.mjs:79-84`). Diff 120 000 ký tự sẽ đắt hơn nhiều (chưa đo).
- `runClaude` không có timeout riêng (`repo:scripts/lib/claude.mjs:165-207`) trong khi `hooks.json` cho phép 300 s (`repo:hooks.json:7`). Khi Antigravity hết hạn hook, tiến trình `claude` con có thể còn chạy mồ côi (chưa kiểm chứng hành vi kill của host).
- Không kiểm `fullyIdle` (`AG-live:hooks:557`): khi còn tác vụ nền (ví dụ job `rescue --background` đang sửa file) gate vẫn review cây đang thay đổi.
- Giới hạn loop: guard `continuationActive` chỉ cho gate chặn **một lần mỗi turn** (`repo:scripts/stop-review-gate-hook.mjs:48`; nghĩa `AG-live:hooks:557`). Đây là chủ ý an toàn nhưng cần ghi vào README: BLOCK lần hai bị bỏ qua.
- Phân tích phản hồi bằng chuỗi: chỉ đọc dòng đầu `BLOCK:`; mọi đầu ra khác (kể cả có lời dẫn) = cho qua (`repo:scripts/stop-review-gate-hook.mjs:22-35`). Có thể dùng `--json-schema` như `review` để chắc chắn hơn (sau khi sửa F-1).
- Chưa rõ hook `Stop` có chạy cho subagent hay không: payload có `rootConversationId` "In a subagent, this is the ID of the top-level conversation" (`AG-live:hooks:260`), gợi ý hook chạy trong cả subagent; tài liệu không nói rõ. Cần kiểm chứng trước khi bật gate với `/swarm` hoặc subagent.

### F-7 (Sev-B) Review chạy trong repo không tin cậy và "rò rỉ" cấu hình người dùng

- `claude -p` không `--bare` sẽ chạy hook và MCP server do repo định nghĩa (`CC-docs:headless:51`). `review --base <ref>` trên PR của người khác thực thi cấu hình đó. Plugin không dùng `--setting-sources`, `--strict-mcp-config`, `--disable-slash-commands`, `--safe-mode`.
- Cấu hình `CLAUDE.md`/plugin cá nhân của user bị nạp vào phiên review: trong EXP-3 prompt tiếng Anh nhưng toàn bộ `summary`/`detail` trả về bằng tiếng Việt, và `cacheCreationInputTokens` ≈ 38 000 cho một prompt 1 dòng (EXP-7). Kết quả review phụ thuộc môi trường từng máy và tốn chi phí cố định cao.
- `rescue` cho phép `--permission-mode bypassPermissions` do agent truyền (`repo:scripts/lib/claude.mjs:4-10,84-92`; skill nói "override permission mode": `repo:skills/claude-rescue/SKILL.md:31`). Chạy nền với `bypassPermissions` không có người xác nhận.
- Chế độ `review`/gate chỉ chặn `Edit`, `Write`, `NotebookEdit` (`repo:scripts/claude-companion.mjs:248`; `repo:scripts/stop-review-gate-hook.mjs:83`); `Bash` vẫn có. Dựa vào `plan` mode để chặn lệnh ghi, chưa kiểm chứng riêng (`CC-docs:headless:353-356` mô tả các mode nhưng không khẳng định `plan` chặn mọi lệnh ghi qua Bash).

### F-8 (Sev-C) Các vấn đề nhỏ

| # | Mô tả | Nguồn |
| :--- | :--- | :--- |
| F-8a | Review không gửi nội dung file untracked, chỉ liệt kê tên; Claude phải tự `Read` | `repo:scripts/lib/git.mjs:65-68`; `repo:scripts/claude-companion.mjs:40` |
| F-8b | `startOrRunJob` ghi đè `job` bằng bản cũ sau khi spawn worker; worker chạy rất nhanh có thể bị ghi đè trạng thái `completed` thành `running` (race, xác suất thấp) | `repo:scripts/claude-companion.mjs:96-100` so với `:49-52,74-81` |
| F-8c | `cancel` đặt `cancelled` nhưng không giữ `sessionId`/đầu ra một phần | `repo:scripts/lib/jobs.mjs:140-144` |
| F-8d | `status` chỉ hiện 15 job, không hiện model/chi phí; không có xóa job cũ | `repo:scripts/lib/render.mjs:75-88` |
| F-8e | `printHelp` liệt kê `--permission-mode plan\|acceptEdits\|auto\|dontAsk\|manual` nhưng parser/CLI còn chấp nhận `bypassPermissions` | `repo:scripts/claude-companion.mjs:142` so với `repo:scripts/lib/claude.mjs:4-10` |
| F-8f | 8 mô tả skill luôn được nạp vào ngữ cảnh khởi động (chỉ `name` + `description`), trong đó 7 skill lặp lại router `claude` | `AG-offline:SKILL.md` mục "Progressive Disclosure"; `repo:skills/*/SKILL.md` |
| F-8g | `claude-setup` không kiểm phiên bản tối thiểu cho cờ mới (ví dụ `--permission-prompts` cần ≥ 2.1.259) | `repo:scripts/lib/claude.mjs:32-61`; `CC-docs:headless:386` |
| F-8h | Không có CI, không có `agy plugin validate` trong pipeline; `package.json` chỉ có script `test` | `repo:package.json:10-12` |

### F-9 Khoảng trống test

- Không có test cho: `review`/`adversarial-review` end-to-end; `jsonSchema` đi qua `buildClaudeArgs`; nhánh Windows `.cmd` + JSON schema; `parseArgs` với `--resume` + task nhiều từ; payload `Stop` thật của Antigravity (chỉ có payload tự dựng trong `tests/hook.test.mjs`); lỗi envelope không có `result`.
- Fake `claude` trong tests không bắt chước các ràng buộc thật (validator schema, `errors[]`), nên test xanh nhưng sản phẩm hỏng (F-1).

---

## 5. Các hướng cải tiến theo thứ tự ưu tiên (để đưa vào `/grill-with-docs`)

Thang đo: **Tác động** (Cao/Vừa/Thấp), **Độ phức tạp** (XS < S < M < L).

### D-1. Sửa `$schema` và thêm contract test với `claude` thật

- Tác động: **Cao** (khôi phục 2 trong 3 lệnh chính). Độ phức tạp: **XS**.
- Nội dung: bỏ khóa `$schema` khỏi schema gửi cho `claude` (xóa khỏi file hoặc loại bỏ lúc đọc ở `repo:scripts/claude-companion.mjs:238`); thêm test fake-claude **kiểm tra schema** và một test tùy chọn (bật bằng biến môi trường, ví dụ `CLAUDE_CONTRACT_TEST=1`) chạy `claude -p --json-schema` thật với prompt rất ngắn.
- Nguồn: F-1; `CC-docs:headless:205`; EXP-1/2/3.
- Câu hỏi thiết kế: giữ `$schema` cho editor (rồi strip khi chạy) hay xóa hẳn? Contract test thật có chấp nhận chi phí ~$0.05 mỗi lần và cần đăng nhập không (nên opt-in)?

### D-2. Hiển thị lỗi thật của `claude` và đọc thêm trường envelope

- Tác động: **Cao** (debug được ngân sách/quyền/API error). Độ phức tạp: **XS-S**.
- Nội dung: trong `parseClaudeJsonOutput` đọc `errors[]`, `subtype`, `terminal_reason`, `permission_denials`, `num_turns`; đặt `errMsg` ưu tiên `errors.join`/`terminal_reason`; hiển thị `permission_denials` trong `renderJobResult` (cho biết `acceptEdits` đã từ chối lệnh nào); bỏ tiền tố `Error:` bị lặp.
- Nguồn: F-2; EXP-4; `CC-docs:headless:193`.
- Câu hỏi: lưu toàn bộ envelope thô vào job (phục vụ debug) hay chỉ trường chọn lọc (giảm dữ liệu nhạy cảm; xem D-4)?

### D-3. Làm lại Stop gate: chỉ chạy khi cần, rẻ hơn, có trần chi phí

- Tác động: **Cao** nếu người dùng bật gate (chi phí và độ ồn mỗi turn). Độ phức tạp: **M**.
- Nội dung đề xuất:
  1. Thêm hook `PostToolUse` (matcher các tool sửa file/`run_command`) ghi cờ "turn đã thay đổi cây làm việc"; `Stop` chỉ review khi có cờ và băm diff khác lần review trước.
  2. Kiểm `fullyIdle === true` (`AG-live:hooks:557`).
  3. Thêm `--max-budget-usd`, `--max-turns`, `--no-session-persistence`, timeout nội bộ nhỏ hơn timeout hook, `--json-schema` thay cho parse `BLOCK:`.
  4. Ghi rõ trong README: guard `continuationActive` chỉ cho chặn 1 lần/turn.
- Nguồn: F-6; `AG-offline:hooks.md` mục "PostToolUse Contract", "Stop Contract"; `CC-docs:cli-reference:118,124`; EXP-3/7/8 (chi phí).
- Câu hỏi mở: dùng `transcriptPath` (`AG-live:hooks:237-260`) để suy ra thay đổi thay vì cờ `PostToolUse`? Hook `Stop` có chạy trong subagent/`/swarm` không (cần thử, vì `rootConversationId` gợi ý có)? Chấp nhận thêm một hook thứ hai (`PostToolUse`) làm tăng chi phí mỗi tool call (hook chạy đồng bộ: `AG-offline:hooks.md` mục "Current Limitations")?

### D-4. Chuyển state sang vị trí bền vững, khóa theo git root, có retention và giảm dữ liệu nhạy cảm

- Tác động: **Vừa-Cao** (độ tin cậy của `status`/`result`/gate, quyền riêng tư). Độ phức tạp: **M**.
- Nội dung: khóa state theo `getGitRoot` thay vì `cwd`; không lưu `prompt`/diff vào file job (chỉ lưu metadata + kết quả); giới hạn số job (ví dụ giữ N job gần nhất); cân nhắc thư mục bền vững thay `os.tmpdir()`.
- Nguồn: F-5; `AG-live:build-plugins:250-256`; `AG-offline:hooks.md` (export `PLUGIN_DATA`).
- Câu hỏi mở: `PLUGIN_DATA` chỉ được tài liệu đảm bảo cho hook/MCP, không cho lệnh do skill chạy. Hai lựa chọn: (a) tự dựng đường dẫn bền vững (ví dụ dưới thư mục home người dùng) dùng chung cho companion và hook; (b) đưa companion thành MCP server (D-8) để nhận `PLUGIN_DATA`. Cần xác nhận bằng thử nghiệm xem biến `PLUGIN_DATA` có thực sự xuất hiện trong môi trường lệnh do skill chạy không (tài liệu im lặng).

### D-5. Củng cố Windows/cross-platform khi gọi `claude`

- Tác động: **Vừa** (người dùng cài bằng shim `.cmd`; bảo mật). Độ phức tạp: **S-M**.
- Nội dung: không dùng `shell:true` với argv thô; phân giải shim `.cmd` thành lệnh thực (hoặc chạy `cmd.exe /d /s /c` với escape đúng); validate `--model`, `--resume` (UUID), `--max-budget-usd` (số) trong `args.mjs`; thêm test dùng fake `claude.cmd` nhận `--json-schema`; bỏ `bypassPermissions` khỏi tập cho phép khi gọi từ agent hoặc yêu cầu cờ xác nhận.
- Nguồn: F-4, F-3, F-7; EXP-6; `AG-live:hooks:218` (lưu ý `cmd.exe` trên Windows).
- Câu hỏi: hỗ trợ cài đặt `claude` nào là bắt buộc (native `.exe`, npm shim, WSL)? Có chặn `bypassPermissions` hay để user tự chịu?

### D-6. Cô lập và giảm chi phí cho phiên review

- Tác động: **Vừa-Cao** (bảo mật khi review nhánh lạ; chi phí; kết quả ổn định). Độ phức tạp: **M** (cần đo thêm).
- Nội dung ứng viên (từng cờ phải đo trước khi chọn):
  - `--strict-mcp-config`, `--disable-slash-commands`, `--exclude-dynamic-system-prompt-sections` (EXP-9 ghi một mẫu đơn $0.053 và 17 570 token tạo cache so với $0.106 và 38 046 của cấu hình mặc định; mẫu đơn, nhiễu cao do cache).
  - `--append-system-prompt` cho chỉ dẫn review.
  - `--bare` chỉ dùng được với `ANTHROPIC_API_KEY`/`apiKeyHelper`, không dùng với OAuth (`CC-help`); cần nhánh cấu hình hai chế độ.
  - Tránh `--setting-sources project`: thử trong EXP-10 làm phiên trả lỗi sau 252 ms với `is_error:true` (nguyên nhân chưa điều tra; nghi liên quan thông tin đăng nhập người dùng).
- Nguồn: F-7; `CC-docs:headless:43-61`; EXP-3/7/8/9/10.
- Câu hỏi mở: ưu tiên "kết quả giống nhau trên mọi máy" (cô lập) hay "tôn trọng CLAUDE.md của người dùng"? Có cần cảnh báo khi review nhánh chưa trust?

### D-7. Thêm thành phần Antigravity gốc: subagent, skill gọn hơn, đường dẫn tương đối

- Tác động: **Vừa** (UX và tiết kiệm quota thật sự). Độ phức tạp: **S-M**.
- Nội dung:
  1. `agents/claude-delegate.md` với `subagent: true`, `mainAgent: false`, `model: flash_lite`, `tools` tối thiểu (chạy lệnh + đọc file), `inheritMcp`/`inheritCustomizations: false`; main agent dùng `invoke_subagent` để ủy thác `rescue --background` rồi tổng hợp, thay vì tự chạy shell. Khớp chính sách "offload song song để tiết kiệm quota" ở `repo:rules/AGENTS.md:7`.
  2. `claude-rescue`: thử `disable-model-invocation: true` hoặc giữ tự động nhưng ghi rõ; cần xác nhận khóa frontmatter bằng `agy plugin validate` (F: hai trang tài liệu khác nhau).
  3. Gộp/đơn giản hóa 8 skill: giữ `claude` làm router và chỉ giữ skill riêng cho lệnh cần `/` rõ ràng; hoặc đặt `scripts/` trong từng thư mục skill (hoặc một wrapper) để dùng đường dẫn tương đối, bỏ hướng dẫn "hai thư mục phía trên".
- Nguồn: `AG-live:build-plugins:404-446,260,316`; `AG-live:skills:68`; `AG-live:subagents:28-63`; F-8f.
- Câu hỏi mở: subagent Antigravity chạy `claude` có thực sự rẻ hơn agent chính không (mô hình `flash_lite` vẫn tốn quota)? Subagent chạy lệnh shell cần `commandExecutionPolicy`, hợp lệ với sandbox không? `agy plugin validate` có chấp nhận `disable-model-invocation` không? Cần thử.

### D-8. Cân nhắc MCP server thay cho "skill → shell → companion"

- Tác động: **Vừa** (tool có kiểu, nhận `PLUGIN_DATA`, cancel/status chuẩn). Độ phức tạp: **L**.
- Nội dung: server stdio khai báo trong `mcp_config.json` (`command: node`, `args: ["${PLUGIN_ROOT}/scripts/mcp-server.mjs"]`, `env: {STATE: "${PLUGIN_DATA}/state"}`) cung cấp tool `claude_review`, `claude_rescue`, `claude_status`, `claude_result`, `claude_cancel`. Skill chỉ còn hướng dẫn khi nào dùng.
- Nguồn: `AG-live:build-plugins:248-281`; `AG-offline:mcp_servers.md`.
- Câu hỏi: đáng đánh đổi độ phức tạp (thêm dependency MCP SDK, giao thức, test) so với vá D-4? Theo ponytail/YAGNI nên làm D-4 trước và chỉ chuyển sang MCP khi cần tool có kiểu hoặc `PLUGIN_DATA`.

### D-9. Cải thiện khả năng dùng `rescue`

- Tác động: **Vừa**. Độ phức tạp: **S-M**.
- Nội dung: cho phép `--allowedTools` (qua flag có whitelist) và/hoặc mặc định hợp lý để chạy test; thêm `--max-turns`; gán trước `--session-id` (UUID) và `--name agy:<jobId>` để cancel/failed vẫn resume được; cân nhắc `--worktree` cho nhánh ghi file; thêm `--permission-prompts none` có kiểm phiên bản ≥ 2.1.259; dùng `stream-json` để `status` hiển thị tiến độ và giữ đầu ra một phần khi `cancel`.
- Nguồn: mục 3.2; F-8c, F-8g; `CC-docs:headless:341-386`; `CC-docs:cli-reference:106,118,122,141,154`.
- Câu hỏi: ưu tiên job nền tự viết hay chuyển sang `claude --bg` + `claude agents --json`/`logs`/`stop` (job nền gốc, nhưng không đi với `-p`, mất cost/envelope)? Mức an toàn mặc định của `rescue`: `acceptEdits` trực tiếp trên cây làm việc hay worktree?

### D-10. Hoàn thiện manifest, CI và tài liệu

- Tác động: **Thấp-Vừa** (UX, khả năng phân phối). Độ phức tạp: **XS**.
- Nội dung: thêm `displayName`, `author`, `homepage`, `license`, `keywords`, `suggestedPrompts` (≤ 3), `$schema` cho `plugin.json`; thêm script CI chạy `agy plugin validate --json` + `jq` lọc `AGENTS.md` (mẫu có trong `AG-live:build-plugins:717-740`) thay vì `--strict` thô; cập nhật README (ví dụ `--resume`, giới hạn gate 1 lần/turn, rủi ro review nhánh lạ).
- Nguồn: mục 2; `AG-live:build-plugins:138-172,701-742,755`.
- Câu hỏi: có định đưa lên Marketplace không? Nếu có, `name: "claude"` vi phạm quy tắc thương hiệu (`AG-live:build-plugins:755`), phải đổi tên (ảnh hưởng tên thư mục cài đặt, state, tài liệu).

### D-11. Sửa parse `--resume` và mở rộng test

- Tác động: **Vừa**. Độ phức tạp: **XS**.
- Nội dung: regex UUID cho `--resume <id>` (hoặc yêu cầu `--resume=<id>` khi có giá trị); test cho ví dụ README; thêm test end-to-end `review` với fake `claude` có validator schema và envelope lỗi không có `result`.
- Nguồn: F-3, F-9; EXP-5.

### D-12. (Tùy chọn) Backend thay thế `claude ultrareview`

- Tác động: **Thấp-Vừa**. Độ phức tạp: **S-M**.
- Nội dung: lệnh `/claude review --cloud` gọi `claude ultrareview [target] --json`, thoát `0`/`1`, `--timeout` (`CC-docs:cli-reference:60`).
- Câu hỏi: điều kiện tài khoản/chi phí của ultrareview chưa kiểm chứng; không chạy trong nghiên cứu này.

### Thứ tự đề xuất

| Thứ tự | Hướng | Lý do |
| :--- | :--- | :--- |
| 1 | D-1, D-2, D-11 | Sửa lỗi hỏng chức năng, đều XS, độc lập, có thể gộp thành một PR nhỏ. |
| 2 | D-5, D-4 | Độ tin cậy/bảo mật nền; D-4 quyết định cấu trúc state mà D-3 và D-9 dùng. |
| 3 | D-3, D-6 | Giảm chi phí và rủi ro của gate/review; cần đo thêm trước khi chốt cờ. |
| 4 | D-9, D-7, D-10 | Cải thiện UX và dùng thành phần Antigravity chưa khai thác. |
| 5 | D-8, D-12 | Chỉ khi có nhu cầu rõ; độ phức tạp lớn hoặc điều kiện chưa kiểm chứng. |

---

## Giới hạn của nghiên cứu (chưa kiểm chứng)

- Chưa chạy `rescue` với `acceptEdits` thật để xác nhận việc `Bash` bị từ chối (chỉ dựa `CC-docs:headless:356`).
- Chưa xác nhận hook `Stop` chạy trong subagent; chưa xác nhận biến `PLUGIN_DATA` có trong môi trường lệnh do skill chạy; chưa xác nhận `disable-model-invocation` được `agy plugin validate` chấp nhận.
- Số liệu chi phí là mẫu đơn trên một máy, bị ảnh hưởng bởi cache prompt (EXP-7 đến EXP-9); chỉ nên coi là bậc độ lớn.
- Chưa điều tra nguyên nhân EXP-10 (`--setting-sources project` gây lỗi) và chưa chạy `claude ultrareview`.
- Đã kiểm chứng `agy` 1.6.1 và `claude` 2.1.346; hành vi ở phiên bản khác có thể khác.

---

## Phụ lục A. Thí nghiệm đã chạy (tái hiện được)

Tất cả chạy ngày 2026-12-20 trên Windows. Script nằm trong `C:\Users\ducqu\.gemini\antigravity-cli\brain\30527f47-cf57-428b-aff7-809e9138a966\scratch\` (`probe.mjs`, `probe2.mjs`, `probe3.mjs`, `cmdprobe.mjs`), ngoài repo.

| ID | Lệnh/Thao tác | Kết quả |
| :--- | :--- | :--- |
| EXP-1 | Node `spawn("claude", ["-p","--output-format","json","--model","haiku","--permission-mode","plan","--max-budget-usd","0.10","--json-schema", <nội dung schema.json nguyên bản>])`, prompt qua stdin | Mã thoát 1, stderr: `Error: --json-schema is not a valid JSON Schema: no schema with key or ref "https://json-schema.org/draft/2020-12/schema"` |
| EXP-2 | Repo git tạm với diff 1 dòng; `node scripts/claude-companion.mjs review --max-budget-usd 0.5` với `CLAUDE_PLUGIN_STATE_DIR` tạm | `Job: rev-bb7cf4 (review) — failed`, `Error: Error: --json-schema is not a valid JSON Schema ...`, exit 1 |
| EXP-3 | Như EXP-1 nhưng xóa khóa `$schema`, `--model sonnet`, `--max-budget-usd 1.0` (probe2 `A-default`) | Thành công: `total_cost_usd ≈ 0.106`, `num_turns 2`, `cacheCreationInputTokens 38046`, có `structured_output` hợp lệ (verdict `needs-attention`, tiếng Việt) |
| EXP-4 | Như EXP-1 (bỏ `$schema`), `--model haiku`, `--max-budget-usd 0.10`, prompt 1 dòng | Envelope: `is_error:true`, `subtype:"error_max_budget_usd"`, `terminal_reason:"budget_exhausted"`, `errors:["Reached maximum budget ($0.1)"]`, không có `result`; `total_cost_usd ≈ 0.186`, cache tạo 71 217 token; mã thoát 1 |
| EXP-5 | `parseArgs(['rescue','--resume','apply','the','top','fix','from','the','last','run'])` | `{"flags":{"resume":"apply"},"positional":["the","top","fix","from","the","last","run"]}` |
| EXP-6 | `foo.cmd` trong `PATH`; `spawnSync("foo")` không shell; `spawnSync("...\\foo.cmd", [..JSON..], {shell:true})` | `ENOENT` khi không shell; khi `shell:true`: cảnh báo `DEP0190` ("arguments are not escaped, only concatenated") |
| EXP-7 | probe3 `C-noslash-strictmcp` (`--disable-slash-commands --strict-mcp-config`) | `total_cost_usd ≈ 0.110`, cache tạo 41 304 |
| EXP-8 | probe3 `D-nopersist` (`--no-session-persistence`) | `total_cost_usd ≈ 0.152`, cache tạo 57 882 |
| EXP-9 | probe3 `E` (`--disable-slash-commands --strict-mcp-config --exclude-dynamic-system-prompt-sections`) | `total_cost_usd ≈ 0.053`, cache tạo 17 570 |
| EXP-10 | probe2 `B-reduced` (`--disable-slash-commands --strict-mcp-config --setting-sources project --no-session-persistence`) | Mã thoát 1, 252 ms, `is_error:true`, `terminal_reason:"api_error"`, `result` dài 33 ký tự (nội dung chưa đọc) |

Các lệnh tham chiếu khác: `claude --version` → `2.1.346 (Claude Code)`; `claude auth status` → `"authMethod": "oauth_token"`; `agy --version` → `1.6.1`; `npm test` → `pass 7 / fail 0`; `git status --short` → `?? AGENTS.md`, `?? docs/`.
