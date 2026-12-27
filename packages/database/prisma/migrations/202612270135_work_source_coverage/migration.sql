ALTER TABLE "RunStep" DROP CONSTRAINT "run_step_state";
ALTER TABLE "RunStep" ADD CONSTRAINT "run_step_state" CHECK (
  stage IN ('parsing', 'vision', 'extraction', 'reconciliation', 'generation', 'source-coverage')
  AND status IN ('queued', 'running', 'succeeded', 'failed', 'skipped')
);
