# uknode 迁移 Cloudflare 改造清单

基线为 `v0.11.0`。建议先用普通画布的测试项目跑通云端自动保存，再迁 AI 画布和真实数据。以下各项可分别确认为一轮开发范围。[版本代码](https://github.com/SoTosorrow/uknode/tree/v0.11.0)

| 顺序 | 改造项 | 具体工作 |
| --- | --- | --- |
| 1 | Worker 入口与个人访问 | 在云端用一个 Worker 托管 Vite 产物 `dist/frontend/` 和同源 `/api`。本地开发也使用 Wrangler 的 Worker 和 D1 模拟环境。先接普通项目的创建、读取和增量保存，沿用现有响应及错误格式。用 Cloudflare Access 限定本人邮箱，并覆盖编辑页面、API 和可访问的预览域名。 [静态资源](https://developers.cloudflare.com/workers/static-assets/) · [Access](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/) |
| 2 | D1 与图数据事务 | 复用 Drizzle 表定义，改造 `src/storage/sqlite.ts` 和 `src/runtime/server/batches.ts` 中依赖同步事务回调的部分。云端将项目归属检查、修订号条件、节点与连线变更、批次回执放在同一原子批次内。整图读取也要让数据对应同一个修订号。 [D1 批次](https://developers.cloudflare.com/d1/worker-api/d1-database/) |
| 3 | 业务表接入 D1 | `src/storage/extensions.ts` 的业务接口直接接收 `BetterSQLite3Database`。让 AI 画布业务提供同一批次可执行的语句，节点与业务字段一起提交。保留图片历史、输入排序和按项目查询引用的现有语义。 |
| 4 | 原图与缩略图 | 将 `src/ext/ai-video/assets.ts` 的文件读写和目录枚举接到私有 R2，建议使用 `ai-canvas/assets/` 前缀。节点和导出 JSON 继续存 `assets/<短文件名>`。保留 SHA-256 去重，处理两次同时上传相同内容以及 R2 成功、D1 登记失败后的重试。缩略图按需交给 Images binding，保留原图下载。 [R2 对象接口](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/) · [Images binding](https://developers.cloudflare.com/images/transform-images/bindings/) |
| 5 | 生图与画布交互 | Worker 从 Secret 读取 `OPENAI_API_KEY`，参考图从 R2 取，结果写回同一素材流程。用接近现有 20 MB 上限的参考图核对内存占用、等待和取消。云端预览中的「打开所在目录」改为「在素材库中定位」。本地脚本消费 JSON 时，提供按短文件名取回所引用原图的方式。 [Worker Secrets](https://developers.cloudflare.com/workers/configuration/secrets/) · [运行限制](https://developers.cloudflare.com/workers/platform/limits/) |
| 6 | 真实数据迁入与切换 | 从 v0.11.0 的一致性 SQLite 备份导出数据。在空 D1 建立当前表结构并登记迁移基线，再导入数据，以免重放会清空旧图的 `0005_project_graph.sql`。把当前素材目录的文件连同历史图片按原名复制到 R2。先用副本核对项目数量、节点与连线、图片历史和导出路径，再短暂停写并切换正式入口。保留切换时的本地备份；若云端已有新编辑，回切前先导出新增数据和素材。 [D1 数据导入](https://developers.cloudflare.com/d1/best-practices/import-export-data/) |

## 普通画布迁移进度

`migration/cloudflare` 的普通画布已接入单一 Worker 和 D1。Wrangler 本地验证覆盖并发保存、回执重放、事务回滚、项目隔离和 600 个节点的一次移动；浏览器验证覆盖首页创建项目、自动保存及服务重启后读回。下一阶段待确认的是 AI 业务表和素材存储。正式 D1、Access、Worker Secret 和真实数据切换需要目标 Cloudflare 账户。

## 第一轮开发范围

第一轮做第 1、2 项中的普通画布读写。用同一个测试项目打开两个标签页，验证相同修订号的两批修改只有一批成功、成功响应丢失后重试返回原回执、非法连线使整批回滚。D1 的条件更新命中零行时仍可能执行成功，修订号冲突必须使整批变更失效。用一次较大的组拖动核对查询参数限制和保存延迟。[D1 批量写入与回滚](https://developers.cloudflare.com/d1/observability/find-expensive-queries/) · [D1 限制](https://developers.cloudflare.com/d1/platform/limits/)

迁移目标是单一 Worker 入口和 D1 写入实现。原 SQLite 版本可从 v0.11.0 标签取得。开发时使用本地模拟数据，实际数据切换单独确认。
