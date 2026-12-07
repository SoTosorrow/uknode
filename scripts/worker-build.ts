import { mkdirSync, writeFileSync } from 'node:fs';
import Ajv from 'ajv';
import standalone from 'ajv/dist/standalone/index.js';
import { batchSchema } from '../src/runtime/protocol.js';

// Workers cannot compile JSON schemas with eval while handling requests.
const output = '.wrangler/generated';
mkdirSync(output, { recursive: true });
const ajv = new Ajv({ code: { source: true } });
writeFileSync(output + '/batch.cjs', standalone(ajv, ajv.compile(batchSchema)));
writeFileSync(output + '/batch.d.cts', "declare const valid: (input: unknown) => input is import('../../src/runtime/protocol.js').ChangeBatch;\nexport = valid;\n");
