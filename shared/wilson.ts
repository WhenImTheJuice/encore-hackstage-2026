/**
 * Wilson score interval lower bound for a Bernoulli proportion.
 *
 * Used to rank tracks by audience approval: `votes` positive votes out of `listens`
 * qualified listens. The lower bound penalises small samples, so 3/3 does not outrank 80/100.
 *
 *   p      = votes / listens
 *   lower  = (p + z^2/(2n) - z * sqrt((p(1-p) + z^2/(4n)) / n)) / (1 + z^2/n)
 *
 * @param votes   positive votes (integer-valued, >= 0)
 * @param listens qualified listens (integer-valued, >= votes)
 * @param z       standard normal quantile, default 1.96 (95% confidence)
 * @throws RangeError if votes > listens or any argument is not a finite number
 * @returns lower bound in [0, 1]; 0 when listens <= 0 or votes <= 0
 */
export function wilsonLowerBound(votes: number, listens: number, z = 1.96): number {
  if (!Number.isFinite(votes) || !Number.isFinite(listens) || !Number.isFinite(z)) {
    throw new RangeError(`wilsonLowerBound: arguments must be finite numbers (votes=${votes}, listens=${listens}, z=${z})`);
  }
  if (votes > listens) {
    throw new RangeError(`wilsonLowerBound: votes (${votes}) cannot exceed listens (${listens})`);
  }
  if (listens <= 0 || votes <= 0) {
    return 0;
  }

  const n = listens;
  const p = votes / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  const lower = (centre - margin) / (1 + z2 / n);

  return Math.min(1, Math.max(0, lower));
}
