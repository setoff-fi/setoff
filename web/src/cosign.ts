// What a member's co-signature is worth for its epoch. The replay (core) says whether the ML-DSA-87 signature verifies and
// for which court of the deployment; this adds what the court settling the epoch, and the verifier it reads, accept: a
// valid signature for another court, or over another image ID, is refused by that verifier.
import type { Cosign } from "@setoff/core";
import { courtLabel, courtOfEpoch, verifierByAddress } from "./deployment.ts";

export interface CosignVerdict {
  /** The co-signature counts for this epoch's court and its netting proof. */
  ok: boolean;
  label: string;
  /** Longer explanation (a tooltip). */
  detail?: string;
}

const bare = (h: string) => h.replace(/^0x/, "").toLowerCase();

export function cosignVerdict(c: Cosign, epoch: bigint | number): CosignVerdict {
  const form = c.form === "cosign2" || c.form === "cosign3" || c.form === "cosign6" ? c.form : undefined;
  if (!c.valid) {
    return { ok: false, label: "Invalid signature", detail: "The ML-DSA-87 signature verifies for no court of the deployment under the member's registered key." };
  }
  const settling = courtOfEpoch(Number(epoch));
  const named = c.court?.toLowerCase();
  if (settling && named && named !== settling.address) {
    const verifier = settling.nettingVerifier ? verifierByAddress(settling.nettingVerifier) : undefined;
    return {
      ok: false,
      label: `Co-signed for ${courtLabel(named)}, not court ${settling.name}: proof refused`,
      detail:
        `A valid ML-DSA-87 ${form ?? "co-signature"}, but over ${courtLabel(named)}. Epoch ${String(epoch)} is settled by court ${settling.name}` +
        (verifier ? `, and ${verifier.name} checks every member's ${verifier.cosign ?? "co-signature"} over court ${settling.name}: it refuses this epoch's proof.` : "."),
    };
  }
  if (form && settling?.nettingVerifier && c.imageId) {
    const pinned = verifierByAddress(settling.nettingVerifier)?.imageId;
    if (pinned && bare(pinned) !== bare(c.imageId)) {
      return {
        ok: false,
        label: "Co-signed another image ID: proof refused",
        detail: `A valid ML-DSA-87 ${form} over image ID ${bare(c.imageId).slice(0, 10)}…, but ${verifierByAddress(settling.nettingVerifier)?.name} pins ${bare(pinned).slice(0, 10)}…: it refuses this epoch's proof.`,
      };
    }
  }
  const where = named ? ` for ${courtLabel(named)}` : "";
  return { ok: true, label: `ML-DSA-87 valid${form ? ` ${form}` : ""}${where}` };
}
