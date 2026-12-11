## [1.9.1] - 2026-12-11

### Fixed
- **云端同步 401 自动恢复**：`serviceToken` 会在 TTL 内提前失效（实测第 3 天）。现在遇到 401 会自动
  `POST /cloud/refresh`，失败再走 `mihlth.py --refresh` 硬续期，然后用同一批任务重试一次；仍失败时
  提示明确写「点云端登录重新扫码」，不再只丢一句 token 过期。
- **睡眠分期被增量拉取截断**：`pull_finest.py --only sleep` 原来整文件覆盖，用 30 天窗口拉一次会把
  400 天历史截成 61 晚。现在按 `(night, bedtime, wake)` / `(night, start, end)` 与本地 CSV 合并，
  窗口外的旧行原样保留；实测 547 晚 → 拉 3 天 → 仍是 547 晚。
- **同步失败提示过长**：面板只显示一句「同步部分失败：… —— 原因；下一步」，不再把 stderr + 三行
  括号提示挤成一行。

### Added
- **一次同步补全最细数据**：`/cloud/sync` 末尾新增 `finest:heart_rate`（3 天增量）与
  `finest:sleep`（30 天增量）两步，睡眠分期和 1 分钟心率不再需要单独跑脚本；任一步失败只标该步。
- **「这一天」的分期补拉**：某晚没有 `segment_details` 时，显示本地分期已补到哪一天，并给一个
  「补拉最近 30 天分期」按钮（走 `/cloud/finest`，不覆盖更早数据）。

### Changed
- 没有 `scripts/pull_finest.py` 的环境（换机器/新用户）不再把最细数据标成失败，而是跳过并提示
  「不影响其他数据」，保证插件可移植。
- 仓库自带 `scripts/pull_finest.py`（含睡眠合并修复）与 `scripts/pull_hr_window.py`，服务调用时自动
  注入 `MIFIT_EXPORT` / `MIFIT_HOME`，任意数据根都能直接补拉最细数据。
