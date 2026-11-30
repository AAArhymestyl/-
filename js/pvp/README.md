# PVP 模块目录

```
js/pvp/
├── core/
│   ├── engine.js      # 2v2 状态机：编成、ban、回合、技能条件、被动、伤害、结算
│   └── rank.js        # 段位、胜点、晋升献祭、计划点、碎卡、回滚、赛季统计
├── channels/
│   └── team.js        # A/B 队内频道：Supabase Broadcast / BroadcastChannel / localStorage
├── cloud/
│   └── authority.js   # 云端权威适配：RPC、Realtime、观战快照、本地降级
├── config/
│   └── training-config.js  # 本月公告、规则表、当天对局规则（本机 + 云端 settings.pvpConfig）
├── ui/
│   ├── training.js    # 训练场入口、大厅、等待、邀请、投骰/编成/ban 前置阶段
│   ├── waiting-bar.js # 全局等待条：跨页面持久显示、点击返回、20 分钟超时销毁
│   ├── invite-bus.js  # 登录后常驻接收裁判/队友/对手邀请，60 秒倒计时弹窗
│   └── referee.js     # 裁判控制台、结算、段位/保护、队伍频道与聊天、训练场对局接管
└── README.md
```

## 入口

- 地图 → 训练场 → 「进入训练场 PVP」→ `#/training-pvp`
- 训练场三个入口：排位对局、娱乐对局、裁判控制台（仅管理者）
- 裁判控制台也可从左侧「卡牌对战」菜单进入

## 数据与存储

- 云端权威：`pvp_matches`（公开状态）、`pvp_match_secrets`（编成/禁牌/引擎，RLS 限制）、`pvp_invites`（邀请）、`pvp_actions`（流水）；迁移见 `supabase/pvp_authority_v1.sql`。
- 所有写入走 `security definer` RPC；前端只读公开表，观战订阅 `pvp_matches` 的 Postgres Changes。
- 对局大厅：`localStorage.sdj_pvp_lobby_v1`，通过 `lobby-main` 频道实时广播；云端可用时自动合并 `pvp_matches`。
- 当前裁判对局：`localStorage.sdj_pvp_match_v1`，由 `referee.js` 读取。
- 训练场完成前置阶段后，会把引擎快照写入大厅对局的 `engine` 字段；裁判台可跨设备「接管对局」。
- 段位/锁/保护/审计：`state.pvp`（本地），计划点进入 `state.wallets`，碎卡/献祭扣减 `state.cards.holdings`。
- 公告/规则：本机 `localStorage.sdj_pvp_config_v1` + 云端 `world_state.settings.pvpConfig`，读取时按 `updatedAt` 取较新的一份。
- 邀请接收：`user-<username>` 频道；接受后写 `sdj_pvp_open_match_v1` 并跳转训练场对应对局。
- 队伍频道码：`sessionStorage.sdj_pvp_team_room`（训练场「进入本队频道」→ 卡牌对战页自动带入）。
- 等待对局：`pvp_matches.wait_deadline`（创建时 `now() + 20 分钟`）；`pvp_waiting_expire_all` 批量销毁超时队伍，`pvp_match_get` 读取单个对局与服务端时间，`pvp_match_leave` 处理主动退出。触发器 `pvp_waiting_guard_match_trg` / `pvp_waiting_guard_invite_trg` 拦住超时对局的开始与邀请，迁移见 `supabase/pvp_waiting_v1.sql`。
- 全局等待条：`localStorage.sdj_pvp_waiting_v1`（对局、角色、截止时间、服务端时钟偏移）、`sdj_pvp_waiting_notified_v1`（创建者弹窗去重）；无状态时从 `sdj_pvp_lobby_v1` 或云端 `pvp_match_list` 恢复。

## 权限与流程

- 裁判控制台仅 `role === "admin"`；其他角色点击提示「暂只有管理者可进入」。
- 邀请顺序：裁判确认 → 邀请搭档/对手；未确认裁判时前端不展示后续邀请按钮。
- 角色校验：玩家只能邀请契约者，契约者只能邀请玩家；接受邀请时再次校验身份与队伍空位。
- 开始条件：裁判已确认 + A/B 各 1 玩家 + 1 契约者（共 4 人）；未满足时「开始」置灰。
- 前置阶段：投骰 3 分钟 → 编成 10 分钟 → 禁牌 5 分钟 → 正式对局；双方提前完成即直接进入下一阶段。
- 等待超时：对局创建后 20 分钟未开始即自动销毁队伍；仅创建者弹出「您创建的对局超20分钟未开始，已自动销毁。」，参与者只收起等待条。
- 退出语义：等待页「返回」只离开页面、保留参与资格并显示全局等待条；只有「退出当前对局」会真正移除成员（创建者退出则销毁整局，reason `creator_left`）。

## 样式

- `css/pvp/referee.css`：裁判台、技能选择、段位/保护。
- `css/pvp/training.css`：训练场入口、大厅、等待、邀请、前置阶段。
- `css/pvp/waiting-bar.css`：全局红色等待条与超时弹窗（含顶部占位与移动端适配）。

## 测试

- `tests/pvp/engine-regression.js`：引擎 P1–P51
- `tests/pvp/rank-regression.js`：段位/经济 K1–K39
- `tests/pvp/authority-unit.mjs`：云端适配层单元测试（缓存、RPC 参数、解包、toLocal、订阅过滤、等待截止/取消原因）
- `tests/pvp/authority-integration.mjs`：真实 Supabase 集成测试 41 项（创建、邀请、越权、满员、阶段顺序、数量校验、RLS 暗牌隔离、引擎、观战、结束、等待超时与主动退出）
- `tests/pvp/simulation-report-unit.mjs`：模拟对战报告单元测试 14 项（官方卡池与 28 项云端覆盖、确定性、行动/被动/Buff/Debuff 状态、批量 20 局一致性、数据文件、HTML 结构、report.js 渲染、charts.js 语法）
- `tests/run.html`：完整回归 317 项 + TP1–TP38 界面烟测（入口、权限、大厅、创建、裁判前置、配置云字段、邀请总线、裁判台接管、云端适配层、本地降级、观战页、邀请弹窗、等待条、超时销毁、返回/退出区分、旧对局恢复、等待条云端回退跳转、等待条快照兜底）

运行方式：

```powershell
# 单元测试（无需云端）
node --test tests/pvp/authority-unit.mjs tests/pvp/simulation-report-unit.mjs

# 云端集成测试（会创建并清理测试账号）
node --use-system-ca --dns-result-order=ipv4first tests/pvp/authority-integration.mjs

# 重新生成官方卡牌模拟报告（拉取当前云端卡牌覆盖）
node --use-system-ca --dns-result-order=ipv4first 02_开发工具/构建脚本/simulate-pvp-report.mjs --refresh-cards

# 浏览器全量回归
# 启动本地静态服务器后打开 tests/run.html
```

## 边界

- `SDJPvpAuthority.available()` 会自动探测云端表：未迁移/未登录/`?local=1` 时退回纯本地模式。
- 云端对局由服务端校验成员、角色、人数、阶段与截止时间；编成/禁牌存在 secrets 表，敌方玩家读不到。
- 正式对局引擎仍由裁判浏览器构建（`pvp_engine_data` 提供双方暗牌），构建后通过 `pvp_engine_publish` 回存。
- 观战页订阅 `pvp_matches.public_state`，只显示血量、回合、状态、公开日志与已公开禁牌。
- 等待倒计时以服务端 `server_now` 校正本地时钟偏移；页面刷新/路由跳转后从 `sdj_pvp_waiting_v1`、本地大厅或云端自动恢复，不依赖单页停留。
- 等待条点击跳转：已在训练场内走 `SDJPvpTraining.openMatchDeep`；本地大厅没有该对局时自动回退云端 `pvp_match_get` 并写回本地大厅，跨页面则通过 `sdj_pvp_open_match_v1` + 路由跳转，训练场初始化同样走云端回退。等待条状态额外保存对局快照，本地与云端都取不到时可直接恢复等待页。
- 队伍频道码是入场凭证，不要公开分享。
