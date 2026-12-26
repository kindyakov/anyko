import type {
  DocumentResultView,
  DocumentsModule,
} from '../../modules/documents';
import {
  balanceEvidenceKey,
  type ObligationEdits,
  obligationError,
} from '../../modules/facts';
import type { WorkSourceRow } from '../../modules/works';
import { isAppError } from '../../platform/errors';
import { brandDocumentId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { attestedDate } from '../../profiles/value-types';

export async function validateObligationEvidence(
  documents: DocumentsModule,
  sources: readonly WorkSourceRow[],
  scope: WorkspaceScope,
  edits: ObligationEdits,
  quotes: Map<string, string>,
) {
  const sourcesById = new Map(
    sources
      .filter(({ deleted }) => !deleted)
      .map((source) => [source.id, source]),
  );
  const results = new Map<string, DocumentResultView>();
  for (const key of ['debts', 'businessDebts'] as const) {
    for (const [index, edit] of (edits[key] ?? []).entries()) {
      if (!edit.balanceEvidence) continue;
      const path = [index, 'balanceEvidence'];
      const { documentId, revision, fragmentId } = edit.balanceEvidence;
      if (sourcesById.get(documentId)?.ocrRevision !== revision)
        obligationError(key, path);
      try {
        let result = results.get(documentId);
        if (!result) {
          result = await documents.internal.queries.result({
            workspaceId: scope.workspaceId,
            documentId: brandDocumentId(documentId),
            revision,
          });
          results.set(documentId, result);
        }
        const fragment = result.fragmentCatalog?.fragments.find(
          ({ id }) => id === fragmentId,
        );
        if (!fragment || fragment.kind === 'gap') obligationError(key, path);
        const quote =
          fragment.text ??
          fragment.rows
            ?.flatMap((cells) => cells.map(({ text }) => text))
            .join(' ');
        if (quote)
          quotes.set(
            balanceEvidenceKey(edit.balanceEvidence),
            quote.slice(0, 4000),
          );
        if (
          edit.cells.amountDate &&
          !attestedDate(edit.cells.amountDate, result.markdown)
        )
          obligationError(
            key,
            [index, 'cells', 'amountDate'],
            'invalid_format',
          );
      } catch (error) {
        if (
          isAppError(error) &&
          (error.kind === 'not_found' || error.kind === 'precondition')
        )
          obligationError(key, path);
        throw error;
      }
    }
  }
}
