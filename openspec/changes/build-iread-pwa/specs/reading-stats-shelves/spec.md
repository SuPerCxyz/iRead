# Spec Delta

## Purpose

让单用户书库能按真实阅读行为展示进度概览、连续阅读与年度目标，并把同一批书籍组织为系统智能范围、手动收藏与系列聚合；统计只来自升级后客户端上报的阅读会话，不伪造历史数据。

## ADDED Requirements

### Requirement: 阅读统计与年度目标

系统 SHALL 仅在客户端显式上报阅读会话后写入 `reading_sessions`，服务端不采集心跳、不推断历史；统计接口 MUST 返回区间内阅读天数、总时长、当前/最长连续天数、已完成与在读数量、按天/按书分布，以及可选的年度目标进度。阶段9；来源 362–366 行。

#### Scenario: 跨天连续阅读

- **WHEN** 用户连续三天产生阅读会话，其中一天跨过本地零点
- **THEN** 会话按服务端默认时区（`Asia/Shanghai`，可用 `tz` 覆盖）落到本地日期，连续天数按本地日期计算；未阅读当天结束前不清零前一天开始的连续记录。

#### Scenario: 未设置年度目标

- **WHEN** 用户尚未设置当年目标
- **THEN** `GET /reading/stats` 的 `yearGoal` 为 `null`，UI 显示“设置目标”，不得编造目标或完成数。

### Requirement: 智能范围与收藏书架

系统 SHALL 提供六个内置智能范围（在读/未读/已读完/最近添加/快速读完/元数据待完善）的实时数量与书籍过滤，并支持手动收藏的多对多归属、排序与幂等批量调整。阶段9；来源 362–366 行。

#### Scenario: 收藏与范围组合筛选

- **WHEN** 用户在收藏视图内继续按关键词、格式或排序筛选
- **THEN** 服务端在既有分页游标上绑定 `collection`/`scope`/`series`，筛选或排序变化返回 400 而不是复用旧游标；收藏重排不影响书籍、进度或原件。

#### Scenario: 未知书籍加入收藏

- **WHEN** 批量 add/order 中包含不存在的书籍或收藏不存在
- **THEN** 整个事务回滚并返回 404，不留下部分归属行。

### Requirement: 系列聚合与元数据

系统 MUST 在索引任务中提取系列名与序号：EPUB 使用 OPF 的 `calibre:series`/`calibre:series_index` 或 `belongs-to-collection`，CBZ/CBR 解析文件名中的“第 N 卷/Vol. N/#N”，PDF 本期不推测；`GET /series` 按系列聚合真实书籍数。阶段9；来源 362–366 行。

#### Scenario: 无系列的书籍

- **WHEN** 书籍没有系列元数据或文件名不含卷号
- **THEN** `book_metadata.series` 保持 `NULL`，不进入系列聚合与 `?series=` 结果，也不因缺少系列被误判为索引失败。

### Requirement: 统计与书架访问控制

系统 MUST 对阅读会话写入、目标设置、收藏与书籍归属写操作要求有效会话、同源校验与 CSRF；失败不泄露 SQL、路径或内部表结构。阶段9。

#### Scenario: 未认证或缺少 CSRF

- **WHEN** 未登录客户端请求书架/统计，或写请求缺少 `X-CSRF-Token`
- **THEN** 分别返回 401 `unauthenticated` 与 403 `forbidden`，不写入任何统计或书架数据。
