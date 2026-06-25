// Minimal ABI for Uniswap v4-periphery StateView (a Uniswap deployment, not ours). Reads a
// known poolId's live state — used to size allocate slippage. Address per chain lives in
// config/deployments.json ("stateView"); fill from https://docs.uniswap.org/contracts/v4/deployments
export const StateViewAbi = [
  {
    type: "function",
    name: "getSlot0",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [
      { name: "sqrtPriceX96", type: "uint160" },
      { name: "tick", type: "int24" },
      { name: "protocolFee", type: "uint24" },
      { name: "lpFee", type: "uint24" },
    ],
  },
  {
    type: "function",
    name: "getLiquidity",
    stateMutability: "view",
    inputs: [{ name: "poolId", type: "bytes32" }],
    outputs: [{ name: "liquidity", type: "uint128" }],
  },
] as const;
