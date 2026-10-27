import type { Address } from "viem";
import { fetchOwnedManagers, type OracleManager } from "@/lib/data/envelopOracle";
import { NoSourceAnswered } from "../sources/types.js";

/**
 * The managers a wallet owns, on every chain the Envelop oracle indexes (task_217). Until this, every tool
 * here took a manager address, so an agent asked "what are my managers?" had to ask the person back.
 *
 * Same call and same filter as the app's `/api/managers` (`fetchOwnedManagers`): only LP managers, by
 * oracle type — the endpoint also lists the wallet's plain v2 wNFTs, often several times as many. The
 * owner is the current one; a manager sent away (to 0xdEaD included) is the recipient's.
 *
 * An oracle that cannot answer is an error, never `[]`: an empty list is a real answer meaning "owns
 * none", and conflating the two would tell someone they have no managers while the oracle is down. No
 * log-scan fallback here — that is hundreds of `eth_getLogs` per chain per request on a public server.
 */
export type OwnedManagers = {
  owner: Address;
  source: "oracle";
  managers: {
    chainId: number;
    manager: Address;
    product: OracleManager["product"];
    implementation?: Address;
    createdBlock?: number;
    url: string;
  }[];
};

const APP = "https://unisafe.envelop.is";

export async function listOwnedManagers(
  owner: Address,
  fetchOwned: (owner: Address) => Promise<OracleManager[]> = fetchOwnedManagers,
): Promise<OwnedManagers> {
  let rows: OracleManager[];
  try {
    rows = await fetchOwned(owner);
  } catch (e) {
    throw new NoSourceAnswered([
      { source: "oracle", reason: e instanceof Error ? e.message : String(e), deterministic: false },
    ]);
  }
  return {
    owner,
    source: "oracle",
    managers: rows.map((m) => ({
      chainId: m.chainId,
      manager: m.manager,
      product: m.product,
      ...(m.implementation ? { implementation: m.implementation } : {}),
      ...(m.blockNumber !== undefined ? { createdBlock: Number(m.blockNumber) } : {}),
      url: `${APP}/manager/${m.chainId}/${m.manager}`,
    })),
  };
}
