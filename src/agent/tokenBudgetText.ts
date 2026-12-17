import { estimateTokenCount } from './tokenEstimate';

/**
 * Keep a head/tail excerpt that fits a token estimate. The marker is included
 * in the budget so callers can pass the exact amount of room they have left.
 */
export function truncateTextToTokenBudget(text: string, maxTokens: number, marker: string): string {
  if (estimateTokenCount(text) <= maxTokens) {
    return text;
  }
  if (maxTokens <= 0) {
    return '';
  }
  const markerTokens = estimateTokenCount(marker);
  if (markerTokens > maxTokens) {
    return '';
  }
  const contentBudget = maxTokens - markerTokens;
  const points = Array.from(text);
  const headBudget = Math.floor(contentBudget * 0.7);
  const tailBudget = contentBudget - headBudget;
  const headCount = largestPrefixWithinTokens(points, headBudget);
  const tailCount = largestSuffixWithinTokens(points, tailBudget);
  if (headCount + tailCount >= points.length) {
    return text;
  }
  return `${points.slice(0, headCount).join('')}${marker}${points.slice(points.length - tailCount).join('')}`;
}

function largestPrefixWithinTokens(points: readonly string[], maxTokens: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokenCount(points.slice(0, middle).join('')) <= maxTokens) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}

function largestSuffixWithinTokens(points: readonly string[], maxTokens: number): number {
  let low = 0;
  let high = points.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokenCount(points.slice(points.length - middle).join('')) <= maxTokens) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low;
}
