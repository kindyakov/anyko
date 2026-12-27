import type { AgentsModule } from '../../modules/agents';
import type { ConnectionsModule } from '../../modules/connections';
import type { DocumentsModule, ResourceLocks } from '../../modules/documents';
import {
  emptyFacts,
  type FactsModule,
  filterObligationEvidence,
  findFactDiscrepancies,
  markSelectedCandidates,
  usesDraftHistory,
} from '../../modules/facts';
import type { GenerationModule } from '../../modules/generation';
import type { ProcessingModule } from '../../modules/processing';
import type { DocumentPackage } from '../../modules/templates';
import type { WorksModule } from '../../modules/works';
import type { Clock } from '../../platform/clock';
import type { WorkId } from '../../platform/ids';
import type { WorkspaceScope } from '../../platform/scope/workspace-scope';
import { projectSourceCoverage } from '../work-agent-draft/source-coverage';
import { readFillingDates } from '../work-generation/filling-dates';
import { requireWork, workLockKey } from '../work-guards';
import {
  packageUpgradeTargets,
  type ResolveWorkPackage,
} from '../work-package';
import { getSourceChanges } from '../work-source-changes';

import { workAvailability } from './work-availability';

// Представление работы: сборка из модулей под блокировкой работы. Курсор читается первым: параллельные
// изменения придут повторно, но не пропадут. Пока исходники не готовы, сведения и запуски скрыты.
export const getWork =
  (deps: {
    clock: Clock;
    works: WorksModule;
    resolvePackage: ResolveWorkPackage;
    availablePackages: () => DocumentPackage[];
    facts: FactsModule;
    processing: ProcessingModule;
    connections: ConnectionsModule;
    generation: GenerationModule;
    documents: DocumentsModule;
    agents: AgentsModule;
    locks: ResourceLocks;
  }) =>
  async (scope: WorkspaceScope, workId: WorkId) => {
    scope.require('works.read');
    return deps.locks.run(workLockKey(scope.workspaceId, workId), async () => {
      const cursor = await deps.works.queries.cursor(scope, workId);
      const { defaultDocumentDate, ...work } = await requireWork(
        deps.works.queries,
        scope,
        workId,
      );
      const sources = await deps.works.queries.sources(scope, workId);
      const { documents: rows, cleanupPending } = sources;
      const pendingUploadCount = await deps.works.internal.pendingUploadCount(
        scope.workspaceId,
        workId,
      );
      const documents = [];
      for (const row of rows)
        if (!row.deleted) {
          try {
            documents.push(
              await deps.documents.internal.queries.get({
                workspaceId: scope.workspaceId,
                documentId: row.id,
                revision: row.ocrRevision,
              }),
            );
          } catch (error) {
            if (!(error instanceof Error && error.message === 'NOT_FOUND'))
              throw error;
          }
        }
      const resolved = deps.resolvePackage(work.packageVersion);
      const { description: pack, factPolicy } = resolved;
      const draftHistory =
        usesDraftHistory(pack.version) ||
        (!cleanupPending &&
          (await deps.facts.revisions.hasHistory({
            workspaceId: scope.workspaceId,
            workId,
          })));
      const packageUpgrades = packageUpgradeTargets(
        pack,
        deps.availablePackages(),
        deps.resolvePackage,
      ).map(({ version, title }) => ({ version, title }));
      const fillingContext =
        resolved.requiresFillingPreview && !cleanupPending
          ? await readFillingDates(deps.generation.internal, deps.clock, {
              workspaceId: scope.workspaceId,
              workId,
              useDefaultDocumentDate: Boolean(pack.defaultDocumentDate),
              fixedDate: defaultDocumentDate,
            })
          : undefined;
      const facts = cleanupPending
        ? emptyFacts(pack.fields)
        : await deps.facts.queries.get(scope, workId, pack.fields);
      const { obligations, questions, ...factValues } = facts;
      const availableDocuments = new Set(documents.map(({ id }) => id));
      const sourceRows = rows.filter(({ id }) => availableDocuments.has(id));
      const pilot = usesDraftHistory(pack.version);
      const showCoverage = pilot && !cleanupPending;
      const sourceCoverage = showCoverage
        ? projectSourceCoverage(
            await deps.processing.internal.sourceCoverage(
              scope.workspaceId,
              workId,
            ),
            sourceRows,
          )
        : undefined;
      const changes = showCoverage
        ? await getSourceChanges(
            deps.processing,
            scope.workspaceId,
            workId,
            sourceRows,
          )
        : undefined;
      const fullyDelivered = new Set(
        sourceCoverage
          ?.filter(
            ({ incompleteCatalog, pages }) =>
              !incompleteCatalog &&
              pages.length > 0 &&
              pages.every(
                ({ status }) =>
                  status === 'delivered' || status === 'processed',
              ),
          )
          .map(({ documentId }) => documentId),
      );
      const processed =
        changes?.unchanged.filter((id) => fullyDelivered.has(id)).length ?? 0;
      const incomplete = (changes?.unchanged.length ?? 0) - processed;
      const availability = await workAvailability(deps, scope, workId, sources);
      return {
        work,
        session: cleanupPending
          ? null
          : await deps.agents.internal.get(scope.workspaceId, workId),
        package: pack,
        ...(draftHistory && { draftHistory: true as const }),
        ...(packageUpgrades.length > 0 && { packageUpgrades }),
        fillingContext,
        documents,
        ...(sourceCoverage && { sourceCoverage }),
        ...(changes && {
          sourceChanges: {
            processed,
            ...(incomplete > 0 && { incomplete }),
            added: changes.added,
            recognitionUpdated: changes.recognitionUpdated,
          },
        }),
        facts: {
          ...factValues,
          ...(usesDraftHistory(pack.version) && {
            questions: (questions ?? []).flatMap(
              ({
                resolved,
                evidence,
                previous,
                previousEvidence,
                ...question
              }) => {
                const available = ({ documentId }: { documentId: string }) =>
                  availableDocuments.has(documentId);
                if (resolved || !evidence.every(available)) return [];
                return [
                  {
                    ...question,
                    evidence,
                    previous: previousEvidence.every(available)
                      ? previous
                      : null,
                    previousEvidence: previousEvidence.filter(available),
                  },
                ];
              },
            ),
          }),
          ...(obligations && {
            obligations: filterObligationEvidence(obligations, (id) =>
              availableDocuments.has(id),
            ),
          }),
          candidates: markSelectedCandidates(facts, pack.fields, factPolicy),
        },
        discrepancyFields: findFactDiscrepancies(
          facts,
          pack.fields,
          factPolicy,
        ),
        agentRuns:
          cleanupPending || !pilot
            ? []
            : (
                await deps.processing.internal.agentRuns(
                  scope.workspaceId,
                  workId,
                )
              ).map((run) => ({
                ...run,
                ...(scope.has('works.edit') &&
                  run.kind === 'analysis' &&
                  (run.status === 'queued' || run.status === 'running') && {
                    canClarify: true as const,
                  }),
              })),
        runs: cleanupPending
          ? []
          : await deps.processing.queries.runs(scope, workId),
        generations: cleanupPending
          ? []
          : await deps.generation.queries.list(scope, workId),
        cursor,
        cleanupPending,
        pendingUploadCount,
        availability,
      };
    });
  };
