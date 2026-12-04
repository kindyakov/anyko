import type {
  AnalysisStepInput,
  WorkFacts,
} from '#backend/modules/agents/index';
import { literalSourceQuote } from '#backend/platform/source-quote';
import type { FactSourceText } from '#backend/profiles/fact-policy';

type Candidate = WorkFacts['candidates'][number];

export function createAnalysisEvidenceBinder(input: AnalysisStepInput) {
  const documents = new Map(
    input.documents.map((source) => [source.id, source]),
  );
  const bindEvidence = async (
    entries: Candidate['evidence'],
    sources?: Map<string, FactSourceText>,
  ) => {
    const evidence: Candidate['evidence'] = [];
    for (const entry of entries) {
      input.signal.throwIfAborted();
      await input.assertCurrent();
      const { documentId, imagePath } = entry;
      const document = documents.get(documentId);
      if (
        !document ||
        (imagePath !== null && !document.images.includes(imagePath))
      )
        return { missing: entry };
      const text = await input.readSource(documentId, imagePath);
      const quote = literalSourceQuote(text, entry.quote);
      if (quote === undefined) return { missing: entry };
      if (sources && imagePath === null && typeof text === 'string')
        sources.set(documentId, { documentId, text });
      evidence.push({ ...entry, quote });
    }
    return { evidence };
  };
  return {
    bindEvidence,
    hasEvidence: async (candidate: Candidate) =>
      !!(await bindEvidence(candidate.evidence)).evidence,
  };
}
