# 小艳麻将 Web 游戏（邀请好友 + 机器人）

一个可以直接开黑约局的四人小艳麻将 Web 游戏：**Go 后端 + React 前端 + SQLite 战绩 + 单容器部署（Docker Compose: app + Caddy 自动 HTTPS）**。

- 6 位房间码 / 邀请链接 `/r/<CODE>`，输入昵称即可入座，无需注册
- 4 个座位：真人可加入 / 顶替机器人，开局时空位自动补普通档机器人
- 三档机器人：简单 / 普通 / 高手（高手基于向听数 + 有效进张）
- 只能自摸、不能吃；碰 / 明杠 / 暗杠 / 补杠；即时杠分；荒庄连庄
- 掉线保留座位与手牌，可凭浏览器身份 token 重连；120 秒未归由机器人托管，归来自动收回
- 房主掉线自动转给下一位在线真人；房主可随时“结束并结算”或结算后“再来一局”
- 快捷短语（固定短语、全桌广播、每玩家 2 秒冷却），不做自由文字聊天与观战
- SQLite 持久化每局结果与最终结算，按房间码查询历史战绩
- 自绘 SVG 麻将牌（万 / 条 / 筒 / 字牌），无外部图片素材；适配桌面、横屏手机与竖屏手机

---

## 进度清单（对应实施计划 11 步）

- [x] 1. 初始化仓库与规则引擎内核（牌、牌墙、胡牌判定、向听 / 进张、番型计分）并补全单测
- [x] 2. 单局牌局状态机（发牌、摸打、碰 / 明杠 / 暗杠 / 补杠、自摸、杠分、荒庄、流局连庄）与确定性模拟测试
- [x] 3. 三档机器人（简单 / 普通 / 高手）及合法性与性能测试（含 2000 局混合模拟 + 40 局全高手模拟）
- [x] 4. 房间与大厅层（座位、房主、邀请加入 / 顶替机器人、锁定、快捷短语、计时器、掉线重连 / 托管、房主转移、再来一局）
- [x] 5. WebSocket 协议与服务端（按座位裁剪快照防作弊、指令校验、断线补发快照、静态资源内嵌、健康检查）
- [x] 6. SQLite 持久化（每局结果与结算写入、房间战绩查询、WAL + 迁移 + `carryover`）
- [x] 7. 前端基础（Vite + React + TS + Zustand、身份 token、WS 退避重连、路由、主题变量）
- [x] 8. 自绘 SVG/CSS 麻将牌与牌桌 UI（手牌、副露、牌河、操作栏、倒计时、结算弹窗、快捷短语、移动端适配）
- [x] 9. 首页 / 大厅 / 结算 / 历史战绩页面与邀请链接
- [x] 10. Dockerfile、docker-compose（app + Caddy）、Caddyfile 与中文 README 部署步骤
- [x] 11. 端到端与加固验证（隐藏信息不泄露、`-race` 竞态、断线重连演练、多浏览器上下文 Playwright E2E、Docker Compose 冒烟）

---

## 1. 已确认规则（实现以此为准）

| 项目 | 实现 |
|---|---|
| 牌张 | 136 张：万 / 条 / 筒 1-9 各 4 张 + 东南西北中发白 各 4 张；索引 0-8 万、9-17 条、18-26 筒、27-33 字牌 |
| 人数 | 固定 4 人 |
| 吃 | 不能吃 |
| 碰 / 杠 | 可碰、明杠（直杠）、暗杠、补杠 |
| 胡牌方式 | 只能自摸；无点炮、一炮多响、抢杠胡 |
| 将牌 | 任意对子做将，无 2/5/8 限制 |
| 胡牌门槛 | 平胡即可胡 |
| 番型与分数 | 平胡 1；碰碰胡 2；清一色 2；小七对 2；十三幺 2；大七对 4；清一色碰碰胡 4。取最高番型，不叠加，自摸不额外翻倍 |
| 大七对 | 七个对子中至少一组是四张相同（豪华七对）；多组四张仍为 4 分 |
| 自摸结算 | 三家各付该番型分 |
| 杠分（即时） | 暗杠：其他三家各付 2；明杠（直杠）：放杠者付 1；补杠：其他三家各付 1 |
| 流局（荒庄） | 已收杠分有效；不查听、不额外赔付；牌墙摸完后最后一张牌的弃牌不允许碰 / 杠，直接荒庄 |
| 局终 | 一人自摸即结束（不是血战到底） |
| 庄家 | 首局随机；之后胡牌者坐庄；荒庄庄家不变（连庄）；庄闲不影响分数 |
| 杠上开花 / 天胡 | 不加成，按普通自摸算（杠后补牌自摸仍只按牌型番数；庄家起手 14 张成胡可自摸或继续打，超时自动自摸） |
| 房间赛制 | 不限局数，房主手动“结束并结算”，按累计积分排名 |

番型只识别上表 7 种；字一色、大三元、混一色、门清等未列牌型不额外算分。同分展示优先级（仅影响称号展示，不影响分数）：
清一色碰碰胡 > 大七对；十三幺 > 清一色 > 碰碰胡 > 小七对。实现见 `internal/rules/win.go` 的 `handTable`。

七对 / 十三幺必须门前清：任何副露（包括暗杠）都会关闭这两种特殊牌型。七对向听数按本规则把四张相同算作两对：`6 - Σ⌊count/2⌋`（见 `internal/rules/shanten.go`）。大七对牌型不会叠加清一色等番型，按最高分取 4 分。

---

## 2. 已确认产品决策摘要

- **加入方式**：6 位房间码（字母表去掉易混淆的 `0/O/1/I`）+ 分享链接 `/r/<CODE>`；输入昵称即可，昵称 1-12 字符，重名自动加数字后缀；`localStorage` 保存玩家身份 token。
- **机器人**：默认普通档；房主可在大厅逐座调整或增删机器人；真人加入优先空位、其次顶替第一个机器人；4 位真人已满时提示房间已满；开始时空位自动补普通档机器人。
- **锁房**：开局后新链接直接提示“房间已开局”，只有原座位 token 能重连。
- **计时**：出牌 / 自摸 / 杠决策 60 秒，碰 / 杠响应 15 秒；超时按普通档策略自动出牌，能自摸则自动自摸；响应超时自动过。
- **掉线 / 托管**：保留座位与手牌；断线超过 120 秒由机器人托管（快照带剩余托管时间 `takeoverAt`），重连立即收回；房主掉线自动转给下一位在线真人。
- **结算**：房主点“结束并结算”二次确认；此前各局与当前未完成局已发生的杠分保留；当前未完成局不再结算自摸、不写 `rounds` 记录，其已发生杠分通过 `carryover` 显式保留。
- **再来一局**：仅房主；回到大厅、积分清零、保留真人与机器人座位及配置；下一次开始牌局时创建新的对局记录。
- **清理**：房内无真人连接超过 30 分钟销毁房间；SQLite 历史记录长期保留。
- **快捷短语**：服务端固定 6 个短语（快点啦 / 打得好 / 哈哈哈 / 不好意思 / 让我想想 / 好运来），全桌广播，每个玩家 2 秒冷却，不落库；前端有 1.8 秒客户端冷却提示。

### 管理后台与人机验证开关

- 管理后台位于 `/admin`，可查看房间 / 对局 / 概览 / 审计日志，并在“参数与运维开关”中热更新全站公告、维护模式、计时参数和 **Cloudflare Turnstile 人机验证开关**。
- 开关项“创建房间时开启 Cloudflare 人机验证（Turnstile）”默认开启。关闭后：`/api/public-config` 返回 `turnstileEnabled: false`（同时隐藏 `turnstileSiteKey`，旧缓存前端也不再显示验证组件），首页创建房间直接提交；服务端（Go 与 Worker 两套实现）同时跳过 `create_room` 的 Turnstile 校验。重新开启后立即恢复校验。设置持久化在 `system_config`；旧版本保存的配置缺少该字段时按“开启”处理。
- 该开关只影响创建房间的人机验证（以及维护模式）；加入房间、历史查询等仍不需要人机验证。关闭期间任何拿到地址的人都能创建房间，请仅在验证服务异常等情况下临时关闭。

---

## 3. 本地运行

环境要求：Go 1.24+（go.mod 含 toolchain go1.27.5，构建时会自动使用带安全补丁的工具链）、Node 24+、pnpm 11+。仓库已提交构建后的前端（`internal/server/dist`），因此可以直接编译单二进制。

### 单二进制（推荐）

```bash
cd /Volumes/dev/work/mahjong
go build -o bin/mahjong ./cmd/server
./bin/mahjong
# 打开 http://localhost:8080 ，数据库默认写入 ./data/mahjong.db
```

修改前端后重新构建：

```bash
cd web
pnpm install --frozen-lockfile
pnpm build        # 产物输出到 ../internal/server/dist，被 Go embed 内嵌
cd ..
go build -o bin/mahjong ./cmd/server
```

### 前后端分离开发

```bash
# 终端 1：后端
cd /Volumes/dev/work/mahjong && go run ./cmd/server        # :8080

# 终端 2：Vite 开发服务器
cd /Volumes/dev/work/mahjong/web && pnpm install && pnpm dev  # :5173，代理 /api 与 /ws 到 :8080
```

打开 `http://localhost:5173`。多开一个无痕窗口或另一个浏览器即可模拟好友加入。

### 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `ADDR` | `:8080` | 监听地址 |
| `DATA_DIR` | `./data` | SQLite 目录（默认库文件 `$DATA_DIR/mahjong.db`） |
| `DB_PATH` | `$DATA_DIR/mahjong.db` | 直接指定 SQLite 文件路径 |
| `TURN_TIMEOUT` | `60s` | 真人出牌 / 自摸 / 杠决策超时 |
| `BOT_TURN_TIMEOUT` | `10s` | 机器人（含托管）决策超时上限 |
| `RESPONSE_TIMEOUT` | `15s` | 碰 / 杠响应超时 |
| `TAKEOVER_TIMEOUT` | `120s` | 掉线后机器人托管等待 |
| `CLEANUP_TIMEOUT` | `30m` | 无真人连接销毁房间等待 |
| `BOT_DELAY_MIN` / `BOT_DELAY_MAX` | `600ms` / `1500ms` | 机器人思考随机延迟 |
| `RESULT_DELAY` | `1500ms` | 单局结果展示后自动开下一局的间隔 |
| `DEAL_DELAY` | `1200ms` | 每局发牌后的展示缓冲（计入本次倒计时截止时间） |
| `PHRASE_COOLDOWN` | `2s` | 快捷短语冷却 |
| `ALLOWED_ORIGINS` | 空 | 额外允许的 WebSocket `Origin`（逗号分隔；同源默认允许） |
| `MAHJONG_SEED` | 空 | 非零时确定性洗牌 / 坐庄 / 机器人延迟，仅用于复现调试与 E2E |

时间参数支持 Go duration 格式（如 `40ms`、`30s`、`30m`），测试通过注入毫秒级配置控制耗时。

---

## 4. 测试与验证

以下命令均在项目根目录 `/Volumes/dev/work/mahjong` 或 `web/` 执行；最终结果见本节末尾。

### Go 单元 / 集成 / 竞态

```bash
go test ./...
go test -race ./...
go test ./internal/rules -run '^$' -bench . -benchtime=200x   # 可选：查看向听 / 进张基准
```

覆盖要点：

- `internal/core`：牌编码、名称、牌墙前后摸牌、洗牌确定性、余牌统计。
- `internal/rules`：7 种番型表驱动测试与边界（七对含四张、多组四张仍 4 分、十三幺、清一色含副露、碰碰胡带杠、任意对子将、同分展示优先级、未列牌型不加分）；向听 / 进张（含四张算两对的小七对、十三幺 13 面听、副露后禁用七对、已见牌扣减）；随机手牌一致性。
- `internal/game`：发牌、天胡可自摸或继续打、碰 / 明杠 / 暗杠 / 补杠流程与杠分、补杠后杠上开花按普通自摸、最后一张弃牌不可响直接荒庄、杠分在荒庄保留、碰后无摸牌不能自摸、空牌墙禁止杠、非法动作无副作用、83 次摸牌流局模拟与牌张守恒。
- `internal/bot`：三档合法性、自摸优先级、普通档孤张字牌优先、高手档向听 + 进张 + 已见牌、碰 / 杠决策、性能（冷缓存平均约 3ms，目标 < 50ms）、2000 局混合模拟（牌张守恒、零和、庄家轮转、全部副露类型被触发）与 40 局全高手模拟。
- `internal/room`：加入 / 重名 / 满员 / 顶替机器人 / 空位优先 / 增删调机器人 / 房主权限、超时自动自摸 / 出牌 / 响应自动过、requestId 幂等与过期动作返回快照不报错、非法动作错误无副作用、断线重连、120s 托管由机器人实际代打并回归收回、房主转移、无人在线清理与重连取消清理、快捷短语冷却与不落库、局中结束保留杠分、自动多局、持久化、再来一局、快照隐藏信息结构审计。
- `internal/server`：HTTP API 校验 / 静态资源 / SPA 回退 / 404 / 405、真实 WebSocket 的多客户端加入、锁房、快捷短语、房主断开转移、token 重连、结束 / 再来一局、历史 token 标记、跨域 Origin 拒绝、畸形帧非致命、WebSocket 线上快照与错误消息防泄露结构检查。
- `internal/store`：真实 SQLite 文件 WAL / 外键 / 迁移、对局生命周期、局写入与累计分、荒庄 NULL、历史排序、token 标记、`carryover`。

### 前端

```bash
cd web
pnpm test        # Vitest + jsdom + Testing Library
pnpm build       # tsc --noEmit && vite build
```

- `TileFace.test.tsx`：34 张牌面全部渲染、唯一中文标签、四花色数量、代表牌、字牌 / 条牌 / 筒牌内容差异、牌背。
- `gameStore.test.ts`：选牌、两击确认、理牌、结算弹窗关闭、Toast、快捷语气泡。
- `roomStore.test.ts`：welcome 保存 token / 快照 / 时钟偏移、忽略旧版本状态、同版本 ack、加入前错误转为 joinError、加入后错误为可关闭 UI 错误、快捷语事件、重连状态机、closed 帧（顶号 / 房间关闭）、离线拒绝发送。

### Playwright E2E（真实 Go 服务 + 真实 Chrome，多浏览器上下文）

前置构建：

```bash
cd /Volumes/dev/work/mahjong
go build -o bin/mahjong ./cmd/server
pnpm --dir web build
pnpm --dir web exec playwright install chromium   # 仅当使用 E2E_CHANNEL=chromium 时需要
```

运行：

```bash
cd web
pnpm e2e                         # 默认 channel=chrome（使用本机 Google Chrome）
# 或： E2E_CHANNEL=chromium pnpm e2e
```

`playwright.config.ts` 会自动启动 `bin/mahjong`（端口 `18090`，毫秒级计时器、`MAHJONG_SEED=20261215`、数据目录 `web/.e2e-data`），测试结束自动关闭。两个用例：

1. `full invite flow: create, join, replace bot, play, settle, history, rematch`
   - 房主创建房间 → 添加并调整机器人 → 好友通过邀请链接输入昵称加入 → 再一位好友顶替机器人座位 → 快捷短语广播 → 房主开局 → 新链接提示已开局 → 多上下文自动出牌 / 碰杠 / 自摸直到观测到自摸与碰杠 → 二次确认结束并结算 → 三端结算页排名 → 历史战绩页（标记“我”）→ 房主“再来一局”回大厅（积分清零、座位与机器人保留、可调难度）→ 新对局记录 → 历史出现两场已结算对局。
2. `reload reconnect, quick phrases, locked room and mobile layout`
   - 手机竖屏加入大厅（无横向溢出并截图）→ 快捷短语广播与客户端冷却 → 房主带机器人开局 → 好友刷新页面凭 token 自动重连回原座位 → 竖屏 / 横屏手机 / 平板视口牌桌截图与无横向溢出检查 → 迟到者打开邀请链接直接看到“房间已开局” → 结束结算。

### Docker / 部署验证

```bash
docker compose config
docker run --rm -v "$PWD/deploy/Caddyfile:/etc/caddy/Caddyfile:ro" -e DOMAIN=mahjong.example.com \
  caddy:2-alpine caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

# 本地纯 HTTP 冒烟（不占用/申请真实证书）
DOMAIN=http://localhost docker compose up -d --build
curl -s http://localhost/healthz
```

实测结果记录在文末“最终验证记录”。

---

## 5. 部署

本项目支持两种完整部署方式：
- **方式 A（推荐，支持 \$0 免费版）：Cloudflare Workers + Durable Objects**（前后端一体化部署在 Cloudflare 边缘，无需自建服务器与 Caddy）
- **方式 B（自建 VPS）：Docker Compose + Caddy 自动 HTTPS**（保留原有 Go 单二进制 + 本地 SQLite）

### 方式 A：Cloudflare Workers + Durable Objects（全量边缘部署）

```
Internet ──▶ Cloudflare Workers (Workers Static Assets 托管 React SPA + /api/* & /ws 路由)
                └──▶ RoomDurableObject (按房间码隔离实例 · WebSocket Hibernation · 内置 SQLite · Alarms)
```

- **支持 Workers Free 计划**：Static Assets + SQLite 版 Durable Objects + WebSocket Hibernation 均包含在免费额度内，且按房间码自动水平扩展。
- **持久化与休眠恢复**：每局历史战绩与进行中的房间状态均同步写入对应房间的 Durable Object SQLite；房间 30 分钟无人连接后自动清理活跃状态，历史战绩仍长期保留在 SQLite 中。

#### 本地开发与构建

```bash
# 1. 安装依赖（根目录与前端）
pnpm install
pnpm --dir web install --frozen-lockfile

# 2. 启动本地 Cloudflare 运行时（前端 HMR + 本地 workerd / Durable Object SQLite）
pnpm dev            # 等价于 npx cf dev，默认 http://localhost:5173

# 3. 测试与构建
pnpm typecheck      # Worker TypeScript 类型检查
pnpm test           # Worker 单测 + 前端单测
pnpm build          # 等价于 npx cf build，产物写入 .cloudflare/output/v1/
```

#### 一键部署到 Cloudflare

```bash
# 首次使用登录 Cloudflare 账号（或配置 CLOUDFLARE_API_TOKEN 环境变量）
npx cf auth login

# 构建并部署前后端与 RoomDurableObject
pnpm deploy         # 等价于 npx cf build && npx cf deploy
```

如需绑定自定义域名，在 `cloudflare.config.ts` 的 `worker` 中加入 `domains: ["mahjong.example.com"]` 后重新执行 `pnpm deploy` 即可（HTTPS 与 WebSocket 代理均由 Cloudflare 自动处理）。

---

### 方式 B：Docker Compose + Caddy 自动 HTTPS（自建服务器）

```
Internet :80/:443 ──▶ caddy (自动 HTTPS + 反向代理 /ws) ──▶ app:8080 (Go + 内嵌前端 + SQLite /data)
```

### 步骤

1. **准备服务器与域名**：安装 Docker Engine 与 Docker Compose 插件；将域名（如 `mahjong.example.com`）的 DNS `A` / `AAAA` 记录指向服务器公网 IP；放行安全组 / 防火墙的 `80/tcp`、`443/tcp`、`443/udp`。
2. **上传项目并配置环境变量**：

   ```bash
   cp .env.example .env
   # 编辑 .env：DOMAIN=mahjong.example.com
   ```

   不要修改 `.env` 里的默认端口之外的东西；Caddy 需要 80/443 来申请证书和做 HTTP→HTTPS 跳转。
3. **构建并启动**：

   ```bash
   docker compose up -d --build
   docker compose ps                 # app 应为 healthy，caddy 应为 running
   docker compose logs -f caddy      # 首次启动可看到证书申请日志
   curl -s https://mahjong.example.com/healthz
   ```

   Caddy 会根据 `DOMAIN` 自动申请并续期 Let's Encrypt 证书；`reverse_proxy app:8080` 自动转发 WebSocket Upgrade（`/ws`）。前端由 Go 二进制内嵌提供，无需额外静态服务器。
4. **验证**：浏览器打开 `https://mahjong.example.com`，创建房间并用另一台设备 / 无痕窗口通过邀请链接加入，确认 HTTP 与 WebSocket 均正常。
5. **数据持久化与备份**：SQLite 位于命名卷 `mahjong-data` 的 `/data/mahjong.db`（WAL 模式，伴随 `-wal` / `-shm`）。容器重建或升级不会丢历史记录；可用：

   ```bash
   docker run --rm -v mahjong_mahjong-data:/data -v "$PWD":/backup alpine \
     tar czf /backup/mahjong-data-$(date +%F).tgz -C /data .
   ```

6. **升级**：拉取新代码后重新 `docker compose up -d --build`。服务重启会丢失未结束房间（已完成的局照常保留在 SQLite，战历史中该场显示“未结算 · 可能已中断”），房主可在重启后重新开房。
7. **仅本地 HTTP 试跑**：`DOMAIN=http://localhost docker compose up -d --build`，打开 `http://localhost`。该模式 Caddy 不启用 TLS，仅用于本地验收。

### 资源与安全说明

- 单实例部署；不支持多实例横向扩展（房间在内存，SQLite 单写者）。
- 生产 systemd 部署（非 Docker 方式）应使用非 root 用户运行，并启用 `deploy/systemd/mahjong.service.d/hardening.conf`：`UMask=0077`、`NoNewPrivileges`、只读系统目录、只允许写 SQLite 数据目录。数据库目录应为 `0700`，数据库 / WAL / SHM 文件为 `0600`。仓库构建使用 Go 1.27.5 toolchain，避免旧标准库漏洞；可随时用 `go run golang.org/x/vuln/cmd/govulncheck@latest -mode=binary <服务器二进制>` 复查。
- 容器以非 root 用户 `mahjong` 运行；`/data` 为唯一持久目录。
- Caddy 自动 HTTPS 要求域名可被公网 ACME 校验访问；如果必须用 IP 或内网，请改用内网 CA / 自签证书或 `DOMAIN=http://...` 并自行评估。
- 历史查询按房间码公开只读，token 只用于标记“我”的座位；系统无账号密码体系，请勿把房间码当作机密。

---

## 6. 项目结构

```
mahjong/
  go.mod / go.sum
  cmd/server/main.go               # 入口、环境变量配置、HTTP 服务、优雅退出
  internal/
    core/                          # 牌编码、名称、136 张牌墙（支持前后摸牌 / 余牌统计）
    rules/                         # 胡牌判定、7 种番型计分、向听数、进张、已见牌
    bot/                           # 简单 / 普通 / 高手；Agent 缓存；View 仅含合法可见信息
    game/                          # 单局状态机（纯函数、无 I/O、可注入牌墙）
    protocol/                      # WS 消息、快照视图、快捷短语、历史 DTO、错误码
    room/                          # Manager + Room actor：座位、房主、加入/顶替、计时器、重连/托管、短语、结算
    server/                        # HTTP API、WS 网关、内嵌前端（dist）、安全响应头
    store/                         # modernc.org/sqlite、WAL、迁移、历史查询
    testutil/                      # 测试用确定性牌墙构造（仅测试使用）
  web/
    src/pages/                     # Home / RoomPage(Lobby/Table/Settlement) / History
    src/components/tiles/          # TileFace(SVG 34 张) / TileBack
    src/components/table/          # Hand / MeldGroup / DiscardRiver / ActionBar / PlayerBadge / QuickPhrase
    src/components/                # RoundResultModal / RoundList / Overlays / Brand
    src/stores/                    # roomStore / gameStore (Zustand)
    src/lib/                       # protocol 类型、ws 退避重连客户端、identity、api、tiles、phrases、format
    src/hooks/                     # useCountdown / useServerNow
    src/styles/                    # 主题变量、基础、首页、房间/大厅/结算、牌桌、历史、响应式
    e2e/                           # Playwright 多浏览器上下文用例
    playwright.config.ts
  internal/server/dist/            # Vite 构建产物（被 Go embed 内嵌；已提交便于直接 go build）
  Dockerfile                       # 三阶段：Node 构建前端 → Go 编译内嵌 → Alpine 运行时
  docker-compose.yml               # app + caddy，命名卷 mahjong-data / caddy_data
  deploy/Caddyfile                 # 自动 HTTPS + 反向代理（含 WebSocket）
  .env.example / .dockerignore
  README.md
```

### 关键设计

- **规则引擎纯函数**：所有胡牌 / 番型 / 向听 / 进张判断都在服务端 `internal/rules`；前端 `ActionBar` 只渲染服务端下发的 `self.options`。出牌请求仍由引擎按当前阶段重新校验。
- **房间 actor**：每个房间一个 goroutine + 命令队列；玩家动作、超时回调、机器人“思考完成”回调、连接 / 断开、房主操作全部串行进入 actor。每次状态变更 `version++`，客户端忽略版本更旧的状态；requestId 在每座位最近 64 条窗口内幂等。
- **快照按座位投影**：
  - `snapshot.self` 仅包含自己的手牌、摸牌、副露、可用操作、截止时间；
  - `snapshot.players[i]` 对所有人只给出 `handCount`、`melds`、`discards`，不存在 `hand` / `hands` / `wall` 字段；
  - `lastEvent` 经过 `SanitizeEvent`：普通摸牌事件不含 `tile`，仅包含摸牌座位；碰 / 杠 / 弃牌等公开牌才带牌值；
  - 错误消息只有 `type/code/message/requestId/version`，不含快照或任何手牌；重复 / 过期动作用当前快照 ack，不产生错误；
  - 上述结构在房间单测与真实 WebSocket 集成测试中都有原始 JSON 审计断言。
- **计时器**：每个待决策阶段生成递增的 `decisionSeq`；旧计时器回调发现序号不匹配直接忽略。发牌后的 `DEAL_DELAY` 计入本次 `deadlineAt` 与机器人首次行动延迟；单局结果后 `RESULT_DELAY` 自动进入下一局。
- **机器人延迟**：机器人 / 托管座位在决策开始时调度一个 `BotDelayMin..Max` 的定时器，回调通过 actor 命令触发 `onBotThink`，不阻塞计时器和其他座位。
- **协议消息**：客户端 `join / action / start / end_match / again / add_bot / remove_bot / set_bot_level / phrase / leave`；服务端 `welcome / state / error / phrase / closed`。全部 DTO 见 `internal/protocol` 与 `web/src/lib/protocol.ts`。

### HTTP API 摘要

| 方法与路径 | 说明 |
|---|---|
| `GET /healthz` | 健康检查，返回 `{"status":"ok","rooms":n,"time":...}` |
| `POST /api/rooms` | 创建房间 `{name, token?}` → 201 `{code, token, seat}`；token 无效 / 缺省时服务端生成 |
| `GET /api/rooms/{code}` | 房间预览 `{exists, phase, locked, humanCount, hostName?}`，不存在 404 |
| `GET /api/history?room=CODE&token=...` | 按房间码返回历史对局与每局记录；token 可选，仅用于标记 `mySeat` / `isMe`，不返回 token 或 hash |
| `GET /api/phrases` | 服务端固定快捷短语列表 |
| `GET /ws` | WebSocket 入口；第一帧必须是 `join` |

---

## 7. 假设与未明确项（均已按此实现）

1. 庄家起手 14 张若已成胡牌（天胡）可选择自摸或继续打；超时自动自摸（按普通自摸算，不额外加成）。
2. 七对 / 十三幺必须门前清；暗杠后不能再算七对 / 十三幺。
3. 同分番型展示优先级：清一色碰碰胡 > 大七对；十三幺 > 清一色 > 碰碰胡 > 小七对；仅影响称号显示，不影响分数。
4. 明杠的 1 分全部由放杠者支付；暗杠、补杠由其余三家各付对应分。
5. 房主结束结算时：此前各局与当前未完成局已发生的杠分保留，当前局不再产生自摸分；当前未完成局不写入 `rounds`，其杠分在 `carryover` 中体现。
6. 房间码 6 位大写字母数字（字母表 32 个字符，去除 `0/O/1/I`），无房间密码；昵称 1-12 个字符，重名自动加数字后缀（保留 12 字符上限）。
7. 单实例部署；不支持多实例横向扩展。
8. 清空浏览器数据或更换设备后无法找回原座位与历史“我”的标记（无账号体系，token 仅在浏览器 localStorage）。
9. 服务重启后进行中的房间与未结算对局丢失；已完成的局仍有战绩记录（历史页会显示该场“未结算 · 可能已中断”）。
10. 玩家主动退出按钮 = 断开连接并保留座位（可凭邀请链接与本地 token 重连），不是弃权或离开座位。

补充约定：

- 座位 `0..3` 按出牌顺序（下家 = 当前座位 +1）；首局庄家由房间随机数在 0..3 中选取。
- 碰后没有摸牌，因此只能出牌，不能自摸 / 暗杠 / 补杠；杠后从牌墙尾部补一张，回到“可自摸 / 可杠 / 可出牌”的决策状态。
- 牌墙已空时不能声明任何杠（没有补牌可摸）；最后一张牌被打出后立即荒庄，不进入响应阶段。
- 响应阶段若某座位有碰 / 明杠资格但超时，自动“过”；同一张弃牌最多只有一位玩家有碰 / 杠资格（每家 4 张的数学约束）。

---

## 8. 与计划的偏差 / 实现说明

1. **对局记录创建时机**：`matches` 行在每次“开始牌局”时创建并写入 4 个座位与玩家信息；“再来一局”只回到大厅、清空当前对局与积分，下一次房主点击“开始牌局”时生成新的对局记录（旧记录保留）。这样房主在再来一局后调整机器人难度时，新对局的 `match_players.bot_level` 是最新配置。历史页始终只展示实际开始过的对局。
2. **`carryover` 字段**：为准确表达“未完成局杠分保留”，在 `SettlementView` 与 `MatchHistory` 中增加了 `carryover`（最终累计 − 已写入各局分差之和）。结算页在有非零 `carryover` 时展示说明；历史页在对应玩家下标注“含杠分 ±x”。
3. **额外字段 / 接口**：快照增加 `serverNow`（用于客户端校准倒计时）、`lastEvent`（已脱敏）、`seats[].takeoverAt`（离线托管倒计时）；HTTP 增加 `GET /api/rooms/{code}` 预览与 `GET /api/phrases`。均不改变规则或已确认决策。
4. **`MAHJONG_SEED`**：新增环境变量用于可复现的调试与 E2E 固定牌局；未设置时使用 `crypto/rand` 播种。默认生产行为是随机的。
5. **Go 依赖版本**：`go.mod` 固定 `modernc.org/sqlite v1.39.1`（要求 Go 1.24），而不是要求 Go 1.26 的最新版，以匹配本机 Go 1.24 及 Docker `golang:1.24-alpine`。
6. **E2E 浏览器**：`playwright.config.ts` 默认 `channel: 'chrome'`（使用本机已安装的 Google Chrome）；如环境没有 Chrome，可运行 `pnpm exec playwright install chromium` 并设置 `E2E_CHANNEL=chromium`。
7. **历史查询 token 语义**：`GET /api/history?room=CODE&token=...` 中 token 只用于标记“我”的座位，不限制返回该房间其他场次；仅传房间码即可查看全部历史，符合“可按房间码查询历史战绩”。
8. **重复 / 过期动作处理**：同一 `requestId` 重复请求返回当前快照（`state.requestId` 回显），不报错；处于错误阶段 / 非本人回合的过期动作同样以当前快照 ack 代替错误；真正的非法动作（如手牌中没有该牌、不能自摸却请求自摸）返回非致命 `error` 消息，状态不变。两种路径都不崩溃、不泄露隐藏信息。
9. **前端交互**：手牌通过“整理”按钮在升序 / 降序间切换；点击选中后再次点击同一张牌或点击“出牌”按钮确认。未实现复杂拖拽或音效，保留基础过渡与倒计时环 / 进度条。
10. **界面扩展**：额外加入了桌面牌桌风向装饰、首页牌扇、结算领奖台式排名卡片等纯视觉元素；所有麻将牌面与牌背均为自绘 SVG，不依赖外部图片或字体文件。

---

## 9. 已知限制与遗留事项

- 房间与未结束对局只存在内存：服务重启会丢失进行中的房间与未结算对局，这是产品决策允许的（已完成各局仍在 SQLite 中）。
- 无账号体系：身份 token 仅在本机浏览器 `localStorage`；清缓存、换设备或换浏览器无法找回原座位与“我”的战绩标记。
- 单实例设计：不能水平扩容多个 app 实例（房间内存状态 + SQLite 单写者）。
- 不支持自由文字聊天与观战；仅固定快捷短语。
- 无机器人难度自适应学习、无自动出牌提示（听牌提示）等增强功能。
- 运行环境需要现代浏览器（ES2022、WebSocket、CSS `dvh`、`backdrop-filter`）；已在 Playwright Chrome 中验证桌面、竖屏手机、横屏手机与平板布局。

---

## 10. 最终验证记录

验证日期：2026-12-16（CST；macOS arm64，Go 1.24.0，Node v24.19.0，pnpm 11.7.0，Docker 29.8.2 / Compose v5.5.0）。

| 项目 | 命令 | 结果 |
|---|---|---|
| Go 全量测试 | `go test ./...` | 全部通过（`core`、`rules`、`game`、`bot`、`room`、`server`、`store`；共 86 个 `Test*` 函数） |
| Go 竞态检测 | `go test -race ./...` | 全部通过，无数据竞争 |
| 机器人 2000 局混合模拟 | 包含在 `go test ./internal/bot` | 807 胜 / 1193 荒庄；自摸 807；碰 7218、明杠 769、暗杠 244、补杠 696；牌张守恒与零和全部通过 |
| 机器人 40 局全高手模拟 | 包含在 `go test ./internal/bot` | 36 胜 / 4 荒庄；冷缓存单步平均约 3ms（< 50ms 目标） |
| 前端类型检查与构建 | `pnpm --dir web build` | 通过（`tsc --noEmit` + Vite 8 构建） |
| 前端单元测试 | `pnpm --dir web test` | 3 个测试文件、22 个用例全部通过 |
| Playwright E2E | `pnpm --dir web e2e` | 2 个用例通过（约 32s）；完整走通建房 → 邀请加入 → 顶替机器人 → 开局 → 出牌 / 碰杠 / 自摸 → 结算 → 历史战绩 → 再来一局；移动端布局无横向溢出。自动对局轮次与碰杠次数随浏览器时序略有浮动：本轮观测到 46 次出牌、10 次碰、1 次自摸（2 局），前一轮观测到 7 次碰、1 次杠、2 次自摸；用例断言至少 4 次出牌、至少 1 次碰/杠与至少 1 次自摸 |
| Compose 配置语法 | `docker compose config` | 通过 |
| Caddyfile 校验 | `caddy:2-alpine caddy validate` | `Valid configuration` |
| Docker 构建与运行 | `DOMAIN=http://localhost docker compose up -d --build` | app 镜像构建成功；`app` 为 healthy，`caddy` 运行并监听 80/443 |
| Caddy 代理 HTTP / WebSocket | 经 `http://localhost` 访问 `/healthz`、`/`、`/ws`、`/api/*` | 页面标题正确；WS 建房 → 加入 → 自动补 3 机器人开局 → 结束结算成功；历史 API 返回 `finished` 且 `mySeat=0` |
| SQLite Docker volume | `docker compose exec app ls -la /data`；`docker compose restart app` 后再查历史 | `/data` 中存在 `mahjong.db`、`mahjong.db-wal`、`mahjong.db-shm`；重启 app 后历史记录仍可查询 |

> 说明：Docker 本地冒烟后已 `docker compose down -v` 清理本地容器与验证数据；生产部署请按第 5 节重新配置真实 `DOMAIN` 并启动。
