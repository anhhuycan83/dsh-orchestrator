/**
 * The two structured contracts exchanged between roles.
 *
 * Both are object-rooted JSON Schemas inside the subset
 * `assertObjectJsonSchema` enforces (type / oneOf / properties / required /
 * additionalProperties / items / enum / const), so `outputSchema` on the child
 * subagent validates them and the tool never parses free-form JSON.
 *
 * Deliberately absent from REVIEW_SCHEMA: `total` and `pass`. The model scores
 * five dimensions; the plugin computes the weighted total and the verdict, so
 * a model cannot declare itself done.
 * @module dsh-orchestrator/schemas
 */

/** The plan Codex hands to CommandCode. */
export const PLAN_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['goal', 'steps', 'expected'],
  properties: {
    goal: {
      type: 'string',
      description: 'One sentence stating the verifiable end state the work must reach.',
    },
    steps: {
      type: 'array',
      description: 'Ordered implementation steps. Each step is independently checkable.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'action', 'acceptance'],
        properties: {
          id: { type: 'integer', description: '1-based position in the plan.' },
          title: { type: 'string', description: 'Short imperative title.' },
          files: {
            type: 'array',
            description: 'Repository-relative paths the step is expected to touch.',
            items: { type: 'string' },
          },
          action: { type: 'string', description: 'What to change and how, concretely.' },
          acceptance: { type: 'string', description: 'How a reviewer proves this step is done.' },
        },
      },
    },
    expected: {
      type: 'array',
      description: 'Observable outcomes a reviewer checks against the final workspace.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['check'],
        properties: {
          check: { type: 'string', description: 'A single verifiable claim.' },
          how: {
            type: 'string',
            description: 'How to verify it: a command to run or an inspection to perform.',
          },
        },
      },
    },
    constraints: {
      type: 'array',
      description: 'Boundaries the executor must not cross (APIs, schemas, style, scope).',
      items: { type: 'string' },
    },
    test_plan: {
      type: 'array',
      description: 'Commands that should pass once the plan is complete.',
      items: { type: 'string' },
    },
  },
})

/** The five-axis review Codex returns after inspecting the workspace. */
export const REVIEW_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['scores', 'criticalIssues', 'feedback', 'nextActions'],
  properties: {
    scores: {
      type: 'object',
      additionalProperties: false,
      required: ['correctness', 'codeQuality', 'security', 'performance', 'maintainability'],
      properties: {
        correctness: {
          type: 'number',
          description: '0-100. Does the change do what the task and plan required, and is it free of defects?',
        },
        codeQuality: {
          type: 'number',
          description: '0-100. Readability, naming, cohesion, error handling, tests added or updated.',
        },
        security: {
          type: 'number',
          description: '0-100. Input validation, secret handling, injection and privilege risks, unsafe defaults.',
        },
        performance: {
          type: 'number',
          description: '0-100. Avoidable cost: needless I/O, quadratic scans, blocking work, bundle weight.',
        },
        maintainability: {
          type: 'number',
          description: '0-100. Fits existing patterns, duplication, coupling, migration and documentation cost.',
        },
      },
    },
    criticalIssues: {
      type: 'array',
      description: 'Blocking defects. Any entry fails the round regardless of score.',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['dimension', 'summary'],
        properties: {
          dimension: {
            type: 'string',
            enum: ['correctness', 'codeQuality', 'security', 'performance', 'maintainability'],
          },
          summary: { type: 'string', description: 'What is wrong, in one sentence.' },
          evidence: { type: 'string', description: 'file:line or command output proving it.' },
        },
      },
    },
    feedback: {
      type: 'array',
      description: 'Concrete defects to fix, ordered by impact. Each line names a file or behavior.',
      items: { type: 'string' },
    },
    nextActions: {
      type: 'array',
      description: 'The exact changes the next execution round should make.',
      items: { type: 'string' },
    },
  },
})
