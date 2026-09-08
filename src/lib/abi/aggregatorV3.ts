// Minimal ABI for a Chainlink AggregatorV3 feed (their deployment, not ours). Only the read the
// manager's oracle itself performs: the latest answer, which is the reference an operator's range has
// to be centred on. Feed addresses come from UniLens.oracleStatus, per currency of the pair.
export const AggregatorV3Abi = [
  {
    type: "function",
    name: "latestRoundData",
    stateMutability: "view",
    inputs: [],
    outputs: [
      { name: "roundId", type: "uint80" },
      { name: "answer", type: "int256" },
      { name: "startedAt", type: "uint256" },
      { name: "updatedAt", type: "uint256" },
      { name: "answeredInRound", type: "uint80" },
    ],
  },
] as const;
