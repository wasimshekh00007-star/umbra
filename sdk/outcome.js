// Normalise a NEAR FinalExecutionOutcome (node or wallet) into { hash, failure, gasBurnt, result, logs }.
export function parseOutcome(outcome) {
  const failure = [outcome.status, ...outcome.receipts_outcome.map((r) => r.outcome.status)].find((s) => s && s.Failure);
  const gasBurnt = Number(outcome.transaction_outcome.outcome.gas_burnt) + outcome.receipts_outcome.reduce((a, r) => a + Number(r.outcome.gas_burnt), 0);
  let result = null;
  const sv = outcome.status && outcome.status.SuccessValue;
  if (sv) { try { result = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(sv), (c) => c.charCodeAt(0)))); } catch { result = null; } }
  return { hash: outcome.transaction.hash || outcome.transaction_outcome.id, failure: failure?.Failure, gasBurnt, receiptGas: outcome.receipts_outcome.map((r) => Number(r.outcome.gas_burnt)), logs: outcome.receipts_outcome.flatMap((r) => r.outcome.logs), result };
}
