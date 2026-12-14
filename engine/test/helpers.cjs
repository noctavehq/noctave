const { ethers, network } = require("hardhat");
const E = (n) => ethers.parseEther(String(n));
const HOUR = 3600, DAY = 86400;

async function now() { return (await ethers.provider.getBlock("latest")).timestamp; }
async function setTime(t) { await network.provider.send("evm_setNextBlockTimestamp", [Number(t)]); await network.provider.send("evm_mine"); }
async function deploy(name, ...args) { const f = await ethers.getContractFactory(name); const c = await f.deploy(...args); await c.waitForDeployment(); return c; }

/** Base fixture: tokens, mark oracle, calendar with 10 daily sessions 14:30-21:00 UTC starting tomorrow. */
async function base() {
  const signers = await ethers.getSigners();
  const usdg = await deploy("MockToken", "USDG test", "USDG");
  const stock = await deploy("MockToken", "sNVDA test", "sNVDA");
  const mark = await deploy("MarkOracle");
  const cal = await deploy("NyseCalendar");
  const t = await now();
  const day0 = Math.floor(t / DAY) * DAY + DAY;
  const opens = [], closes = [];
  for (let i = 0; i < 20; i++) { opens.push(day0 + i * DAY + 14.5 * HOUR); closes.push(day0 + i * DAY + 21 * HOUR); }
  await cal.addSessions(opens, closes);
  for (const s of signers.slice(0, 8)) { await usdg.mint(s.address, E(1_000_000)); await stock.mint(s.address, E(10_000)); }
  return { signers, usdg, stock, mark, cal, opens, closes };
}

async function approveAll(tokens, owners, spender) {
  for (const t of tokens) for (const o of owners) await t.connect(o).approve(spender, ethers.MaxUint256);
}

module.exports = { E, HOUR, DAY, now, setTime, deploy, base, approveAll, ethers };
