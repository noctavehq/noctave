require("@nomicfoundation/hardhat-chai-matchers");
require("@nomicfoundation/hardhat-ethers");
const networks = {};
if (process.env.RH_RPC_URL && process.env.DEPLOYER_KEY) networks.robinhood = { url: process.env.RH_RPC_URL, accounts: [process.env.DEPLOYER_KEY] };
module.exports = { solidity: { version: "0.8.24", settings: { optimizer: { enabled: true, runs: 200 }, viaIR: true } }, networks };
