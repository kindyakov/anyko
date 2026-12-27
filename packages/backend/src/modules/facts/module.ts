import { hasSubmittedAttachments } from '@anyko/document-values/attachments';

import type { Tx } from '../../platform/transactions';

import { acceptRunCandidates } from './application/accept-run-candidates';
import { confirmValues } from './application/confirm-facts';
import {
  atPublishedObligationRevision,
  draftRevisionStore,
  readDraftHistory,
  saveDraftRevision,
} from './application/draft-history';
import { editValues } from './application/edit-values';
import { readAnalysisFacts } from './application/read-analysis-facts';
import { readFacts } from './application/read-facts';
import { resolveQuestion } from './application/resolve-question';
import { detachDraftSource } from './domain/detach-source';
import { filterObligationEvidence } from './domain/obligation-draft';
import { invalidateObligationRecognition } from './domain/recognition-basis';
import { restoreDraft } from './domain/restore-draft';
import { packageFacts, refreshFactEvidence } from './domain/values';

import type { FactsModule, FactsPorts, FactsStore, WorkFacts } from './index';

export interface FactsDeps {
  store: FactsStore;
  newId: () => string;
  // Хранилище внутри транзакции действия (infrastructure).
  storeFor: (tx: Tx) => FactsStore;
}

export function createFactsModule(deps: FactsDeps): FactsModule {
  const bind = (store: FactsStore): FactsPorts => ({
    revisions: {
      read: (ref, fields, policy, page, pageSize, versionFields) =>
        readDraftHistory(
          store,
          ref,
          fields,
          policy,
          page,
          pageSize,
          versionFields,
        ),
      hasHistory: (ref) => draftRevisionStore(store).hasHistory(ref),
      recorded: (ref, revision) =>
        draftRevisionStore(store).recorded(ref, revision),
      async valuesAt({ workspaceId, workId, packageVersion }, revision) {
        const snapshot = await draftRevisionStore(store).find(
          { workspaceId, workId },
          revision,
        );
        return snapshot?.packageVersion === packageVersion
          ? snapshot.facts.values
          : undefined;
      },
      async accept(ref, revision) {
        const facts = await store.get(ref.workspaceId, ref.workId);
        await draftRevisionStore(store).accept(ref, revision, facts);
      },
      resolveQuestion: resolveQuestion(store),
      publishAgent: (ref, before, after, origin) =>
        saveDraftRevision(
          store,
          ref,
          before,
          atPublishedObligationRevision(
            before,
            after,
            origin.previousRevision + 1,
          ),
          origin,
        ),
      async transfer(ref, origin, after) {
        const before = await store.get(ref.workspaceId, ref.workId);
        await saveDraftRevision(store, ref, before, after, origin);
      },
      async restore(
        { workspaceId, workId, packageVersion },
        origin,
        versionFields,
      ) {
        const ref = { workspaceId, workId };
        const target = await draftRevisionStore(store).find(
          ref,
          origin.restoredFrom,
        );
        if (!target) return null;
        const current = await store.get(workspaceId, workId);
        const change = {
          ...origin,
          packageVersion: target.packageVersion,
          ...(target.packageVersion !== packageVersion && {
            previousPackageVersion: packageVersion,
          }),
        };
        await saveDraftRevision(
          store,
          ref,
          current,
          restoreDraft(
            current,
            target.facts,
            versionFields(target.packageVersion),
            change,
          ),
          change,
        );
        return target.packageVersion;
      },
    },
    internal: {
      erase: (workspaceId, workId) => store.erase(workspaceId, workId),
      async detachDraftSource(
        { workspaceId, workId, packageVersion },
        documentId,
        packageEvidence,
      ) {
        const detach = (facts: WorkFacts, version: string) => {
          const { fields, policy } = packageEvidence(version);
          return detachDraftSource(facts, documentId, fields, policy ?? {});
        };
        await store.revisions?.rewriteSource(
          { workspaceId, workId },
          documentId,
          detach,
        );
        await store.save(
          workspaceId,
          workId,
          detach(await store.get(workspaceId, workId), packageVersion),
        );
      },
      async purgeSourceHistory(workspaceId, workId, documentId) {
        await store.revisions?.purgeSource({ workspaceId, workId }, documentId);
      },
      async removeSubmittedAttachment(workspaceId, workId, documentId, fields) {
        if (!hasSubmittedAttachments(fields)) return;
        const facts = await store.get(workspaceId, workId);
        const rows = facts.values.submittedAttachments;
        if (!Array.isArray(rows)) return;
        const kept = rows.filter((row) => row.documentId !== documentId);
        if (kept.length === rows.length) return;
        await store.save(workspaceId, workId, {
          ...facts,
          values: { ...facts.values, submittedAttachments: kept },
        });
      },
      async defaultDocumentDate(workspaceId, workId, date) {
        const facts = await store.get(workspaceId, workId);
        if (facts.values.documentDate == null)
          await store.save(workspaceId, workId, {
            ...facts,
            values: { ...facts.values, documentDate: date },
          });
      },
      async removeDocumentEvidence(
        workspaceId,
        workId,
        documentId,
        fields,
        factPolicy,
      ) {
        await store.revisions?.purgeSource({ workspaceId, workId }, documentId);
        const allows = (id: string) => id !== documentId;
        const facts = refreshFactEvidence(
          await store.get(workspaceId, workId),
          (evidence) => (allows(evidence.documentId) ? evidence : null),
          fields,
          factPolicy,
        );
        if (facts.obligations)
          facts.obligations = filterObligationEvidence(
            facts.obligations,
            allows,
            { includeQuotes: true, includeHistorySources: true },
          );
        await store.save(workspaceId, workId, facts);
        return packageFacts(facts, fields);
      },
      async refreshEvidence(
        workspaceId,
        workId,
        documentId,
        refresh,
        fields,
        factPolicy,
        invalidateDraftBasis,
      ) {
        const refreshSnapshot = (snapshot: WorkFacts) => {
          const updated = refreshFactEvidence(
            snapshot,
            refresh,
            fields,
            factPolicy,
          );
          return invalidateDraftBasis
            ? invalidateObligationRecognition(updated, documentId)
            : updated;
        };
        await store.revisions?.rewriteSource(
          { workspaceId, workId },
          documentId,
          refreshSnapshot,
        );
        const facts = refreshSnapshot(await store.get(workspaceId, workId));
        await store.save(workspaceId, workId, facts);
        return packageFacts(facts, fields);
      },
    },
    commands: {
      acceptRunCandidates: acceptRunCandidates({
        store,
        newObligationId: deps.newId,
      }),
      edit: editValues({ store }),
      confirm: confirmValues({ store }),
    },
    queries: {
      get: readFacts({ store }),
      forAnalysis: readAnalysisFacts(store),
    },
  });
  return {
    ...bind(deps.store),
    in: (tx) => bind(deps.storeFor(tx)),
  };
}
