# Autonomous Café Operations Agent

**Live site:** https://lsu1579-source.github.io/autonomous-cafe-operations-agent/
**Repository:** https://github.com/lsu1579-source/autonomous-cafe-operations-agent

## 1. The Project Purpose and Intended User

This project simulates a fictional university-area café selling five products with shelf lives of one to seven days. Each evening, a strategy decides the next day's order.

The intended users are business students and prospective café owners. The project shows the waste–stockout trade-off and evaluates, by operating profit, waste rate and demand fill rate, whether a learning agent outperforms three common ordering rules. This is a new project, not an extension of Project 1.

![Four-strategy simulation dashboard](docs/images/simulation-dashboard.png)
*Simulation dashboard comparing four ordering strategies.*

## 2. Instructions to Run or Use the Project

The live site needs no login. The interface is in Korean:

- **Simulation (시뮬레이션):** choose 30, 60 or 90 days (운영 기간) and a scenario number (시나리오 번호), then Run (시뮬레이션 실행). Options add closing discounts (마감 할인 비교) or an agent without stockout correction (품절 보정 비교). Results show each product, a daily replay of decisions and reasons, and forecasts versus actual demand.
- **Official evaluation (공식 평가 결과)** shows Section 4's fixed results; **Model and strategies (모델 및 전략 설명)** explains assumptions and formulas.

Identical settings reproduce identical results; single runs are demonstrations, not the official evaluation.

Locally, run this in the cloned repository's root and open http://localhost:8000/ (`file://` does not work):

```bash
python3 -m http.server 8000
```

No build, backend or external AI API is needed. Tests need Node.js 20+ (one is skipped because the original evaluation JSON is not in the repository):

```bash
npm ci
npm test
```

## 3. How the Agent Works

The objective is to maximize operating profit: full-price and discount revenue minus the purchase cost of all ordered units, including the pre-opening order. Waste and lost sales are not subtracted again; this is a model metric, not net profit.

Each day: delivery, group orders, full-price sales, closing discounts (if enabled), disposal, then the next-day order (none on the last day). To order, the agent:

1. **Observes** inventory by expiry date, its own sales and stockouts, shelf lives, weekday, exam periods, weather from the decision day to two days ahead, and known advance group orders. True demand drives the simulator but is hidden from the agent.
2. **Learns** demand from store full-price sales with a regularized negative binomial regression. Stockout-day sales may understate demand, so it raises them using its forecast distribution, within a cap; stockout days with zero store sales are excluded. Discount sales and group orders are not used.
3. **Forecasts** demand and its uncertainty.
4. **Evaluates** each candidate quantity with an ordering evaluation score: expected arrival-day revenue, plus later sales valued at purchase cost, minus purchase cost.
5. **Selects** the highest score (smaller quantity in a tie). The score approximates one decision, not period profit or a global optimum.

When enabled, it selects the discount rate (0, 10, 20, 30, 40 or 50%) maximizing expected discount revenue on expiring stock. The runtime uses no LLM or reinforcement learning.

Baselines: fixed ordering (reference quantity × order factor), target-stock replenishment (target minus sellable stock) and moving-average ordering (target from recent store sales), each including known group orders ([formulas](docs/ARCHITECTURE.md)).

**Recorded example:** in scenario demo-1 (60 days), after closing on day 5 the agent forecast sandwich walk-in demand of 15.6 units (standard deviation 7.2) with no sellable stock for the arrival day. It evaluated 60 quantities (0–59), choosing 16 and expecting 13.0 sold and 3.0 wasted (score KRW 29,855). Sandwiches last one day, so it balanced sales against waste.

![Day-5 sandwich order rationale](docs/images/agent-decision.png)
*Recorded sandwich ordering decision on day 5.*

## 4. The Acceptance Criteria and the Result of Each

- **Parameter selection:** each strategy had 25 candidate settings, tested on the same 20 tuning scenarios (2,000 runs). This limits, but does not remove, tuning bias toward the agent.
- **Final evaluation:** selected parameters ran once on 100 separate 60-day scenarios not used for tuning, with no re-selection. All strategies face the same demand, weather and events in each scenario, and the main comparison has closing discounts off. Ten conditions (1,000 runs) include agent variants and default-parameter strategies; 1,000 reruns matched.

| Strategy | Mean operating profit (KRW) | Waste rate | Full-price demand fill rate |
|---|---:|---:|---:|
| Fixed ordering | 9,064,195 | 4.71% | 94.41% |
| Target-stock replenishment | 8,821,539 | 6.71% | 92.65% |
| Moving-average ordering | 8,849,573 | 8.05% | 94.92% |
| Adaptive agent | 9,761,712 | 2.95% | 97.49% |
| Agent with closing discounts (separate comparison) | 9,993,668 | 1.35% | 97.49% |

Waste rate = disposed ÷ received units; fill rate = full-price units sold ÷ true full-price demand (walk-in plus group); both pooled over 100 scenarios. MAE is mean absolute error.

| Criterion | Target | Result | Status |
|---|---|---|---|
| AC1 Profitability | Mean operating profit ≥ 3% above moving-average | +10.31% (+7.70% over fixed ordering, the strongest baseline); beat each baseline in all 100 scenarios | PASS |
| AC2 Inventory efficiency | Lower waste than moving-average; fill rate ≥ 90% | 2.9458% vs 8.0538%; 97.491% | PASS |
| AC3 Learning | Lower forecast error (MAE against true full-price demand) in the last 30 days than the first 7 | 4.00909 → 2.84319 (29.1% lower) | PASS |
| AC4 Markdown decisions (closing discounts) | Same agent, discounts on vs off: lower waste rate, mean operating profit maintained or increased | +KRW 231,956; waste 2.9458% → 1.3454% | PASS |
| AC5 Reliability | No direct access to past or future true demand; same-seed reproducibility; every order and discount decision logged with a reason | 121 information-access tests passed; 1,000 result and 100 scenario fingerprints matched; 180,000 order and 30,000 discount decisions all logged with reasons | PASS |

Results apply only within the simulation. The Official evaluation screen adds confidence intervals, product results and a sensitivity analysis not used for judgments.

![Official evaluation, all criteria passed](docs/images/official-evaluation.png)
*Official evaluation results across 100 scenarios.*

## 5. A Short Account of My Work Process

Instead of generating the whole website at once, I organized development in stages (environment, inventory, engine, baselines, agent, discounts, experiments, interface) to catch errors before later stages built on them. Each followed my requirements, with Claude Code implementation and tests, ChatGPT review and independent checks, and fixes; I approved commits only after regression tests passed. Information limits and decision explanations were designed in from the start.

Two review findings shaped the design:

- Before the official evaluation, the evaluation code could pass AC3 with inconsistent error sums and accept altered requirements. Both were fixed with regression tests, and criteria and parameters were locked before evaluation runs.
- A failed run could leave an old result looking current. A new result is now accepted only after simulation, preparation and display all succeed; otherwise the previous result is kept and labelled.

## 6. The AI Systems I Used, What They Contributed, and How I Verified What I Kept

- **Claude Code** wrote the code and tests, ran experiments, fixed bugs, and committed and pushed.
- **ChatGPT** reviewed designs and code, helped me write step-by-step instructions, ran independent checks in a reconstructed environment and found defects.
- **I** chose the topic, users, scope and acceptance criteria, reviewed every report, and configured GitHub Pages.

Claude Code also drafted and revised this README, and ChatGPT reviewed its technical wording, figures and fit with the assignment requirements. Across revisions and word-count checks, I reviewed and approved its structure and changes, and personally captured and selected three screenshots.

- **Claude Code:** all 481 tests pass on four Node.js versions (20.0.0 to 24.23.0) with the original evaluation JSON. On the live site, 140 browser checks (one checks local file opening) and 27 deployment checks passed; all 57 deployed files matched the repository.
- **Independent checks by ChatGPT:** 3,400 reruns reproduced the official and supplementary results exactly; 479/479 tests passed at the final interface review; 108 before/after simulations matched in all 54 paired conditions. ChatGPT reviewed the live site but could not run browser automation.

## 7. Known Limitations and Unresolved Failures

- Demand is synthetic, and the agent's model resembles the simulator's structure, which may favor it. Profit excludes rent and labor.
- The simulation assumes exact weather forecasts up to two days ahead and discount customers separate from full-price customers, with no cannibalization or extra cost.
- The agent's sandwich fill rate (91.48%) trails moving-average ordering (96.15%); its bagel and cake waste rates exceed some baselines.
- Stockout correction raised profit in 99 of 100 scenarios and improved fill rate, but added about 1.76 percentage points of waste.
- Forecast error worsened in one scenario (eval-38: 2.674 → 3.155).
- Parameters are the best fixed candidates, not global optima; the 14-day moving-average window is the search range's upper limit.
- Bootstrap intervals reflect only variation between simulated scenarios.
- Only Chromium was tested (not Safari, Firefox or phones). Main-thread calculation may briefly freeze slow devices.
