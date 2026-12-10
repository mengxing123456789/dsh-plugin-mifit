# 竞品逆向社会分析（REA）与采纳记录

这份文档记录「1.8.0 里那些指标是从哪来的、为什么这么算、哪些故意没抄」。
做这件事的方法：用 `reverse-engineer-anything`（REA）的「证据优先」流程，把同类项目拉到
本地做源码级核对（不是看博客转述），再把结论落到可测试的纯函数上。

## 一、分析对象与取到的证据

| 项目 | 形态 | 取到的材料 | 用途 |
|---|---|---|---|
| **Elevate**（thomaschampagne/elevate，develop） | 开源 Electron/Angular 桌面训练分析 | `appcore/src/app/fitness-trend/**`：`fitness.service.ts`、`day-fitness-trend.model.ts`、`training-zone.enum.ts`、`fitness-trend-user-guide.component.html` | CTL/ATL 递推式、TSB 五档阈值、状态说明文案的组织方式 |
| **GoldenCheetah**（master） | 开源 C++ 训练分析（桌面） | `src/Metrics/PMCData.cpp`、`AerobicDecoupling.cpp`、`Banister.cpp`、`RunMetrics.cpp`、`TRIMPPoints.cpp` | 时间常数的默认值（42/7）、解耦（Pa:Hr）算法、Banister 递推形式 |
| **intervals.icu** | 闭源 Web | 只有公开营销页（应用需登录，无可分析 bundle） | 只作为「产品形态」参考，不引数据 |

> 闭源应用（intervals.icu、Strava、Garmin Connect）没有可离线分析的产物，这里不假装逆向了它们；
> 能核对的是开源实现，能引用的公开口径（Friel 的解耦阈值、Foster 的 monotony/strain）单独标注。

## 二、核对到的关键事实（逐条可指到源文件）

1. **CTL/ATL 递推**（Elevate `fitness.service.ts:238-243`）
   ```ts
   ctl = ctl + (dayStress.finalStressScore - ctl) * (1 - Math.exp(-1 / 42));
   atl = atl + (dayStress.finalStressScore - atl) * (1 - Math.exp(-1 / 7));
   tsb = ctl - atl;
   ```
   与我们原有实现 `ctl += (d - ctl) / 42` 在数学上**不完全相同**：`1-e^{-1/42} ≈ 0.02353`，
   而 `1/42 ≈ 0.02381`，单步差 1.2%；连续 84 天递推会放大成可见差异（约 0.5–1 个点）。
   已改成 `exp` 形式，与两个成熟实现对齐，便于用户拿别的工具的数字对照。

2. **GoldenCheetah 默认常数**（`PMCData.cpp:59-69, 134-135`）
   `ltsDays_ = 42`、`stsDays_ = 7`，且 `lte_ = exp(-1/ltsDays_)`、`ste_ = exp(-1/stsDays_)`。
   —— 与 Elevate 一致，可以认为这是行业默认。

3. **TSB 五档**（Elevate `training-zone.enum.ts`）
   ```
   FRESHNESS = 25, NEUTRAL = 5, OPTIMAL = -10, OVERLOAD = -30
   ```
   区间判定是 `tsb <= 阈值` 逐级下探：≤ −30 过度负荷 / ≤ −10 最佳 / ≤ 5 中性 / ≤ 25 新鲜 / > 25 过渡。
   我们采用同一组阈值（`formZoneOf()`），并在测试里把 −30、−10、5、25 四个边界逐一定死。

4. **有氧解耦（Pa:Hr）**（GoldenCheetah `AerobicDecoupling.cpp:24-40`）
   把活动按时间对半分，比较两半的「心率 ÷ 配速/功率」比值；比值上升超过 **5%** 表示这次
   运动的强度高于有氧阈（Friel 的原始口径）。本版没有实装 —— 见第四节。

5. **Foster 单调性 / 压力**（公开口径：monotony = 周日均负荷 ÷ 标准差，strain = 周负荷 × monotony）
   GoldenCheetah 主仓没有独立实现，但在 PMC 生态里广泛使用；我们按定义自实装。

## 三、本版（1.8.0）采纳了什么

| 采纳项 | 来源 | 落点 | 我们做的改进 |
|---|---|---|---|
| `exp(-1/42)` / `exp(-1/7)` 递推 | Elevate + GoldenCheetah | `trainingModel()` | 与两大实现同口径，数字可跨工具对照 |
| **起始预热** | 两者都用「全部历史」递推 | `trainingModel()`：从最早记录起算、最多回溯 365 天 | 只有 84 天窗口时，体能会被系统性低估；现在首日不再从 0 起算 |
| TSB 五档 + 文案 | Elevate | `formZoneOf()` + 状态标签 | 中文分档标签与解释；阈值写成可测函数 |
| **状态色带** | Elevate 的 zone 着色思路 | `dualTrend()` 底部 4px 彩带 | 与 CTL/ATL 共用 x 轴，一眼看出「这段是新鲜还是过度负荷」，且不遮挡曲线 |
| **荷升（ramp rate）** | GoldenCheetah/PMC 生态常用 | `fit.ramp7` + 越界告警 | 只在 >8 点/周时提示，不打扰 |
| **单调性 / 压力** | Foster（公开口径） | `fit.monotony` / `fit.strain` | 标准差 <0.5 时不出数（避免除零产生假的高单调性） |
| 展示窗口自适应 | —— | `fit.span`（28–84 天） | 数据只有一个月时不再画 84 天的空白 |

## 四、暂缓与已补做的部分

- **负荷口径（TRIMP / rTSS）**：原先只有小米 `train_load`（黑盒）。1.9.0 起做成**可切换口径**
  （`LOAD_METRICS`：小米 / TRIMP / rTSS），默认仍是小米——不悄悄换口径，换的时候在卡片上明示，
  并且只和同口径的历史比较。rTSS 的阈值配速用「近期最快 5km+ 配速」估算，属于代理值，已写在提示里。
- **有氧解耦**：1.9.0 已实现（`decouplingOf()`），但只对**有 ≥4 个带心率的公里分段**的课次出数；
  间歇课、配速缺失段直接返回 `null` 而不是猜。算法用「前后半段的 心率×配速 比值」——
  与 `AerobicDecoupling.cpp` 同义，但基于分段而非 1 Hz 流，注释里写明了这个差别。
- **Elevate 的多运动类型（游泳/骑行 FTP 折算）**：本插件只面向跑步，引入多运动会把 UI 与口径都稀释。
- **GoldenCheetah 的 Banister 拟合**（`Banister.cpp:475-476`，双指数 g/h 模型）：
  需要功率/速度的高频流做参数拟合，对跑步 HR 数据没有稳定收益。


## 五、可复现性

- 源码位置：`plugins/dsh-plugin-mifit/.rea/{elevate,GoldenCheetah}`（浅克隆 + sparse-checkout，不入库）
- 复现命令：`npm run test:training`（含 12 条分带边界 / 荷升 / 单调性断言）
- 关键常量在代码里都有出处注释，改阈值时请同时改测试，别只改代码。
