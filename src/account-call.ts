/**
 * One call to a connected account, by whichever route it was connected.
 *
 * A tool holds a picked account (a name, an address, whose it is) and asks
 * for an operation. Here the credential is looked up and attached: the
 * deployment and its secret for a script account, a token for a sign-in.
 * Neither is ever on the object the tool holds, and neither comes back.
 *
 * Both routes answer in the same shape for the same operation, which is
 * what lets every tool be written once (google-api.ts says where they
 * differ).
 */
import { accessTokenFor, scriptFor, type PickedAccount } from "./accounts.js";
import { callScript, type Operation } from "./appsscript.js";
import { callGoogle, type CallResult } from "./google-api.js";

export async function callAccount(
  account: Pick<PickedAccount, "id" | "provider">,
  op: Operation,
  args: Record<string, unknown> = {},
  /** How long to wait: a send gives one (outbox.ts). */
  timeoutMs?: number,
): Promise<CallResult> {
  if (account.provider === "google") return callGoogle(() => accessTokenFor(account.id), op, args, timeoutMs);
  const script = scriptFor(account.id);
  if (!script) return { ok: false, error: "That account is no longer connected." };
  return callScript(script.url, script.secret, op, args, timeoutMs);
}
