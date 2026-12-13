# Focus book backtest

Test 2021-12-23 → 2026-12-11 (4.97 years), ₹1 crore start, 288 stocks that were in F&O at some point, universe point-in-time by week.

| Strategy | CAGR | Total | Max drawdown | Sharpe | Trades | Win rate | Avg win | Avg loss | Profit factor |
|---|---|---|---|---|---|---|---|---|---|
| Base: 5 positions, 1× capital, both exits | 1% | 5.3% | -33.6% | -0.18 | 113 | 31.9% | 16.3% | -7.4% | 0.91 |
| 3 positions | -1.9% | -8.9% | -38.9% | -0.25 | 70 | 30% | 15.5% | -7.4% | 0.8 |
| 8 positions | 5.5% | 30.2% | -28.6% | 0.03 | 174 | 37.9% | 15.9% | -7.6% | 1.11 |
| 1.5× leverage | -1.7% | -8.2% | -47.3% | -0.14 | 113 | 31.9% | 16.3% | -7.4% | 0.87 |
| No persistence (any top-20 stock) | 1.4% | 7.4% | -36.1% | -0.15 | 110 | 33.6% | 16.6% | -8.1% | 0.93 |
| Exit only on 2 closes below 50-day avg | -3.8% | -17.6% | -35.2% | -0.42 | 108 | 29.6% | 14.3% | -7.7% | 0.71 |
| Exit only when rank drops (no price rule) | 0.2% | 1.1% | -37.4% | -0.2 | 96 | 37.5% | 15.9% | -9.3% | 0.88 |
| Tighter: 1 close below 50-day avg | -1.4% | -6.8% | -37.3% | -0.33 | 130 | 31.5% | 13.3% | -6.7% | 0.83 |
| Wider: 2 closes below 100-day avg | -5.9% | -26.2% | -44% | -0.51 | 98 | 31.6% | 13.8% | -9.1% | 0.63 |
| Add 3-ATR trailing stop | -6.9% | -30% | -38.2% | -0.7 | 186 | 36.6% | 8% | -6% | 0.72 |
| Add 5-ATR trailing stop | -4.4% | -19.9% | -41.3% | -0.49 | 122 | 31.1% | 13% | -7.4% | 0.72 |
| Profit lock: after +25%, stop to breakeven and trail 4 ATR | -2.2% | -10.3% | -34.4% | -0.35 | 119 | 31.9% | 14.7% | -7.6% | 0.79 |
| Profit lock: after +40%, trail 6 ATR | 0.7% | 3.7% | -33.6% | -0.2 | 114 | 31.6% | 16.2% | -7.3% | 0.9 |
| Time stop: exit if no new high for 40 sessions and gain < 5% | 1.1% | 5.5% | -33.1% | -0.18 | 113 | 32.7% | 15.5% | -7.3% | 0.91 |
| Trim half when 30% above the 50-day avg | 1.6% | 8% | -33.6% | -0.17 | 119 | 34.5% | 18.6% | -7.3% | 0.93 |
| Regime leverage: 1.5× strong, 1× neutral, 0.5× weak, 0.25× very weak | -1.7% | -8% | -38.8% | -0.37 | 225 | 47.1% | 12.2% | -6.6% | 0.85 |
| Regime exposure, no leverage: 1× / 0.75× / 0.4× / 0.2× | 0.7% | 3.7% | -24.5% | -0.39 | 219 | 48.4% | 13.6% | -6.6% | 0.94 |
| No market filter | 7.4% | 42.5% | -29.1% | 0.15 | 145 | 36.6% | 15.1% | -7% | 1.11 |
| Sized by 2% risk instead of equal weight | 0.9% | 4.3% | -28% | -0.27 | 113 | 31.9% | 16.3% | -7.4% | 0.93 |
| Double costs (0.2% per side) | 0.2% | 0.8% | -34.5% | -0.23 | 113 | 31.9% | 16.3% | -7.4% | 0.89 |
| NIFTY (index, price only) | 8.8% | 51.8% | -16.5% | 0.22 | — | — | — | — | — |
| MOM30 (index, price only) | 8% | 46.8% | -31.8% | 0.17 | — | — | — | — | — |
| MIDCAP100 (index, price only) | 15.9% | 108.4% | -21.3% | 0.58 | — | — | — | — | — |

## Year by year (%)
| Year | Base | NIFTY | MOM30 | MIDCAP100 |
|---|---|---|---|---|
| 2021 | 0 | 1.6 | 0.7 | 1.7 |
| 2022 | -20.7 | 4.3 | -6.4 | 3.5 |
| 2023 | 22.6 | 20 | 40.7 | 46.6 |
| 2024 | 20.6 | 8.8 | 20 | 23.9 |
| 2025 | -15.6 | 10.5 | -5.1 | 5.7 |
| 2026 | 6.4 | -0.8 | -2.8 | 3.1 |

Base: max drawdown -33.6% (2024-10-14 → 2025-11-21); longest time below a previous peak 788 days; top 10 trades = -694% of net profit.

Best trades: TRENT 2024-03-15→2024-11-01 77%, RECLTD 2023-08-21→2024-02-29 82%, BSOFT 2023-10-11→2024-03-07 42%, ABCAPITAL 2025-06-13→2026-02-02 39%, NATIONALUM 2025-11-21→2026-03-25 41%, CUMMINSIND 2024-03-22→2024-07-23 26%, TVSMOTOR 2022-07-11→2022-11-23 25%, MANAPPURAM 2025-03-21→2025-07-11 17%, GLENMARK 2023-05-25→2023-10-25 25%, MCX 2023-11-17→2024-03-07 21%

Worst trades: IDEA -17%, BSOFT -15%, INDIACEM -18%, CHAMBLFERT -15%, IIFL -13%, MCX -13%, MANAPPURAM -11%, LTTS -12%
