require("@nomicfoundation/hardhat-chai-matchers");
require("@nomicfoundation/hardhat-ethers");
const fs = require("node:fs");
const os = require("node:os");
const networks = {};
if (process.env.RH_RPC_URL && process.env.DEPLOYER_KEY) networks.robinhood = { url: process.env.RH_RPC_URL, accounts: [process.env.DEPLOYER_KEY] };
// Robinhood Chain testnet. The wallet lives outside the repo (~/.noctave-testnet/deployer.key, a testnet-only mnemonic).
const keyFile = process.env.NOCTAVE_TESTNET_KEY || os.homedir() + "/.noctave-testnet/deployer.key";
if (fs.existsSync(keyFile)) networks.rhtest = { url: "https://rpc.testnet.chain.robinhood.com", chainId: 46630, accounts: { mnemonic: fs.readFileSync(keyFile, "utf8").trim(), count: 10 } };
module.exports = { solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true } }, networks };
