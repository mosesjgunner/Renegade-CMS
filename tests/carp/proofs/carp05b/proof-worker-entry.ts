// CARP-05B browser proof — Worker bundle entry.
// Wires the production execution worker (execution-worker.ts) into
// this Worker's global scope. Bundled by esbuild into proof-worker.js.
import { installExecutionWorker } from '../../../../src/modules/creator-studio/carp/execution-worker'

installExecutionWorker(self as never)
