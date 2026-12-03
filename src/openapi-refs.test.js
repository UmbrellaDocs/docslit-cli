import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { dereferenceSpec } from './openapi-refs.js';
import { loadSpec } from './openapi.js';
import { applyOverlay } from './overlay.js';
import { query } from './jsonpath.js';

let dir;
beforeEach(async () => { dir = await mkdtemp(path.join(os.tmpdir(), 'docslit-refs-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const write = async (rel, text) => {
  await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await writeFile(path.join(dir, rel), text);
  return path.join(dir, rel);
};

const HEAD = "openapi: 3.1.0\ninfo: { title: T, version: '1' }\n";

describe('dereferenceSpec', () => {
  it('resolves same-file, other-file, nested relative and file: URL references', async () => {
    await write('schemas/pet.yaml', "type: object\nproperties:\n  owner: { $ref: 'owner.json' }\n  err: { $ref: '../api.yaml#/components/schemas/Err' }\n");
    await write('schemas/owner.json', '{"type":"object","properties":{"name":{"type":"string"}}}');
    await write('schemas/with space.yaml', 'type: boolean\n');
    const api = await write('api.yaml', `${HEAD}paths:
  /pets:
    get:
      parameters: [{ $ref: '#/components/parameters/Limit' }]
      responses:
        '200':
          description: ok
          content: { application/json: { schema: { $ref: 'schemas/pet.yaml' } } }
        '201':
          description: url
          content: { application/json: { schema: { $ref: '${pathToFileURL(path.join(dir, 'schemas/owner.json')).href}' } } }
        '202':
          description: encoded
          content: { application/json: { schema: { $ref: 'schemas/with%20space.yaml' } } }
components:
  parameters:
    Limit: { name: limit, in: query, schema: { type: integer } }
  schemas:
    Err: { type: object, properties: { msg: { type: string } } }
    Tilde: { $ref: '#/components/schemas/a~1b~0c' }
    a/b~c: { type: string }
`);
    const { spec, problems } = await dereferenceSpec(api);
    expect(problems).toEqual([]);
    const get = spec.paths['/pets'].get;
    expect(get.parameters).toEqual([{ name: 'limit', in: 'query', schema: { type: 'integer' } }]);
    expect(get.responses['200'].content['application/json'].schema).toEqual({
      type: 'object',
      properties: {
        owner: { type: 'object', properties: { name: { type: 'string' } } },
        err: { type: 'object', properties: { msg: { type: 'string' } } },
      },
    });
    expect(get.responses['201'].content['application/json'].schema.properties.name.type).toBe('string');
    expect(get.responses['202'].content['application/json'].schema).toEqual({ type: 'boolean' });
    expect(spec.components.schemas.Tilde).toEqual({ type: 'string' });
  });

  it('lets keys beside $ref override the target and copies each target', async () => {
    const api = await write('api.yaml', `${HEAD}paths: {}
components:
  schemas:
    Base: { type: string, description: base }
    A: { $ref: '#/components/schemas/Base', description: overridden }
    B: { $ref: '#/components/schemas/Base' }
`);
    const { spec } = await dereferenceSpec(api);
    expect(spec.components.schemas.A).toEqual({ description: 'overridden', type: 'string' });
    expect(spec.components.schemas.B).toEqual({ type: 'string', description: 'base' });
    expect(spec.components.schemas.B).not.toBe(spec.components.schemas.Base);
  });

  it('turns self-referencing schemas into cycles, and reports pure $ref loops', async () => {
    const api = await write('api.yaml', `${HEAD}paths: {}
components:
  schemas:
    Node:
      type: object
      properties:
        parent: { $ref: '#/components/schemas/Node' }
        children: { type: array, items: { $ref: '#/components/schemas/Node' } }
    A: { $ref: '#/components/schemas/B' }
    B: { $ref: '#/components/schemas/A' }
`);
    const { spec, problems } = await dereferenceSpec(api);
    const parent = spec.components.schemas.Node.properties.parent;
    expect(parent.type).toBe('object');
    expect(parent.properties.parent.properties.parent).toBe(parent.properties.parent);
    expect(parent.properties.children.items.properties.parent.type).toBe('object');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/loop/);
  });

  it('leaves $ref inside example, default, const and enum values alone, but not inside properties of those names', async () => {
    const api = await write('api.yaml', `${HEAD}paths:
  /x:
    get:
      responses:
        '200':
          description: ok
          content:
            application/json:
              example: { $ref: 'literal-1' }
              examples:
                inline: { summary: s, value: { $ref: 'literal-2' } }
                shared: { $ref: '#/components/examples/Shared' }
components:
  examples:
    Shared: { summary: shared, value: { $ref: 'literal-3' } }
  schemas:
    Err: { type: string }
    Literals:
      default: { $ref: 'literal-4' }
      enum: [{ $ref: 'literal-5' }]
      examples: [{ $ref: 'literal-6' }]
      properties:
        default: { $ref: '#/components/schemas/Err' }
        example: { $ref: '#/components/schemas/Err' }
        examples: { $ref: '#/components/schemas/Err' }
`);
    const { spec, problems } = await dereferenceSpec(api);
    expect(problems).toEqual([]);
    const media = spec.paths['/x'].get.responses['200'].content['application/json'];
    expect(media.example).toEqual({ $ref: 'literal-1' });
    expect(media.examples.inline.value).toEqual({ $ref: 'literal-2' });
    expect(media.examples.shared).toEqual({ summary: 'shared', value: { $ref: 'literal-3' } });
    const lit = spec.components.schemas.Literals;
    expect(lit.default).toEqual({ $ref: 'literal-4' });
    expect(lit.enum).toEqual([{ $ref: 'literal-5' }]);
    expect(lit.examples).toEqual([{ $ref: 'literal-6' }]);
    expect(lit.properties).toEqual({ default: { type: 'string' }, example: { type: 'string' }, examples: { type: 'string' } });
  });

  it('reports missing files, missing targets and remote references without fetching them', async () => {
    const api = await write('api.yaml', `${HEAD}paths:
  /x:
    get:
      responses:
        '200': { $ref: '#/components/responses/Missing' }
        '201': { $ref: 'nofile.yaml' }
        '202': { $ref: 'https://example.invalid/r.yaml' }
        '203': { $ref: '#anchor' }
`);
    const { spec, problems } = await dereferenceSpec(api);
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/nothing at #\/components\/responses\/Missing/);
    expect(problems[1]).toMatch(/file not found: nofile\.yaml/);
    expect(problems[2]).toMatch(/Remote \$ref "https:\/\/example\.invalid\/r\.yaml" in api\.yaml is not fetched\. Bundle the spec/);
    expect(problems[3]).toMatch(/only JSON Pointer/);
    expect(spec.paths['/x'].get.responses['202']).toEqual({ $ref: 'https://example.invalid/r.yaml' });
    await expect(loadSpec(api)).rejects.toThrow(/OpenAPI spec has errors: .*npx @redocly\/cli bundle/);
  });

  it('reads YAML like Redocly: dates stay strings and merge keys apply', async () => {
    const api = await write('api.yaml', `${HEAD}paths: {}
components:
  schemas:
    base: &base { type: object, description: shared }
    D:
      <<: *base
      example: 2024-01-01
`);
    const { spec } = await dereferenceSpec(api);
    expect(spec.components.schemas.D).toEqual({ type: 'object', description: 'shared', example: '2024-01-01' });
  });

  it('keeps overlay descendant queries finite on cyclic specs', async () => {
    const api = await write('api.yaml', `${HEAD}paths: {}
components:
  schemas:
    Node: { type: object, description: node, properties: { next: { $ref: '#/components/schemas/Node' } } }
`);
    const { spec } = await dereferenceSpec(api);
    expect(query(spec, '$..description').length).toBeGreaterThan(0);
    const out = applyOverlay(spec, { actions: [{ target: '$..[?@.type == "object"]', update: { 'x-seen': true } }] });
    expect(out.components.schemas.Node['x-seen']).toBe(true);
  });
});
