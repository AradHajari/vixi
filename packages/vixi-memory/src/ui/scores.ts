import type { ExplainCandidate } from "../core/retrieval.ts";

export interface ScoreSegments {
  readonly bm25: number;
  readonly vector: number;
  readonly ppr: number;
  readonly weight: number;
  /** Score lost to the scope factor; drawn as a ghost segment after `final`. */
  readonly scopeLoss: number;
  readonly final: number;
}

const RRF_K = 60;
const rrfTerm = (rank: number | null) => (rank === null ? 0 : 1 / (RRF_K + rank));

/**
 * Splits retrieval's `final = (0.6·rel + 0.4·ppr) · (0.5 + 0.5·w) · scope` into additive parts:
 * the weight-independent half `0.5·scope` goes to relevance (split between BM25+trigram and vector
 * by their RRF terms) and PPR; the `0.5·w·scope` half is credited to weight; scope's cut is
 * `base · (0.5 + 0.5·w) · (1 − scope)`. bm25 + vector + ppr + weight === final.
 */
export const scoreSegments = (scores: ExplainCandidate["scores"]): ScoreSegments => {
  const base = 0.6 * scores.relNorm + 0.4 * scores.pprNorm;
  const lexical = rrfTerm(scores.bm25Rank) + rrfTerm(scores.trigramRank);
  const vectorTerm = rrfTerm(scores.vectorRank);
  const vectorShare = lexical + vectorTerm === 0 ? 0 : vectorTerm / (lexical + vectorTerm);
  const relevance = 0.6 * scores.relNorm * 0.5 * scores.scope;
  return {
    bm25: relevance * (1 - vectorShare),
    vector: relevance * vectorShare,
    ppr: 0.4 * scores.pprNorm * 0.5 * scores.scope,
    weight: base * 0.5 * scores.weight * scores.scope,
    scopeLoss: base * (0.5 + 0.5 * scores.weight) * (1 - scores.scope),
    final: scores.final,
  };
};
