import hardhatEthers from "@nomicfoundation/hardhat-ethers";
import hardhatMocha from "@nomicfoundation/hardhat-mocha";
import { defineConfig } from "hardhat/config";

export default defineConfig({
  plugins: [hardhatEthers, hardhatMocha],
  solidity: {
    version: "0.8.28",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },
  networks: {
    localNode: {
      type: "http",
      chainType: "l1",
      url: process.env.TRACEABILITY_RPC_URL ?? "http://127.0.0.1:8545",
      chainId: Number(process.env.TRACEABILITY_CHAIN_ID ?? "31337"),
    },
    sepolia: {
      type: "http",
      chainType: "l1",
      url: process.env.TRACEABILITY_RPC_URL
        ?? "https://ethereum-sepolia-rpc.publicnode.com",
      chainId: 11155111,
      accounts: process.env.TRACEABILITY_SIGNER_PRIVATE_KEY
        ? [process.env.TRACEABILITY_SIGNER_PRIVATE_KEY]
        : [],
    },
  },
});
