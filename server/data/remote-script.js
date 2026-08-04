import { parse } from 'acorn';
import { upstreamError } from '../lib/errors.js';

const MAX_SCRIPT_BYTES = 8 * 1024 * 1024;

function propertyName(node) {
  if (!node.computed && node.type === 'Identifier') return node.name;
  const value = literalValue(node);
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new Error('Unsupported object property');
  }
  return String(value);
}

// Only JSON-equivalent AST nodes are accepted. In particular, calls, member
// access, functions, templates with expressions and identifiers are rejected.
export function literalValue(node) {
  if (!node) throw new Error('Missing literal node');
  switch (node.type) {
    case 'Literal':
      if (node.regex || typeof node.value === 'bigint') throw new Error('Unsupported literal');
      return node.value;
    case 'ArrayExpression':
      return node.elements.map((item) => (item === null ? null : literalValue(item)));
    case 'ObjectExpression': {
      const result = Object.create(null);
      for (const property of node.properties) {
        if (property.type !== 'Property' || property.kind !== 'init' || property.method || property.shorthand) {
          throw new Error('Unsupported object member');
        }
        result[propertyName(property.key)] = literalValue(property.value);
      }
      return result;
    }
    case 'UnaryExpression': {
      const value = literalValue(node.argument);
      if (node.operator === '-' && typeof value === 'number') return -value;
      if (node.operator === '+' && typeof value === 'number') return value;
      if (node.operator === '!' && typeof value === 'boolean') return !value;
      throw new Error('Unsupported unary expression');
    }
    case 'TemplateLiteral':
      if (node.expressions.length === 0) return node.quasis[0].value.cooked;
      throw new Error('Dynamic template is not allowed');
    default:
      throw new Error(`Non-literal node ${node.type} is not allowed`);
  }
}

export function parseAssignments(source, allowedNames, { optionalNames = [] } = {}) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_SCRIPT_BYTES) {
    throw upstreamError('Fund data payload is missing or too large');
  }

  let tree;
  try {
    tree = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
  } catch (error) {
    throw upstreamError('Fund data payload is not valid JavaScript', { reason: error.message });
  }

  const allow = new Set(allowedNames);
  const optional = new Set(optionalNames);
  const result = Object.create(null);
  for (const statement of tree.body) {
    if (statement.type !== 'VariableDeclaration') continue;
    for (const declaration of statement.declarations) {
      if (declaration.id.type !== 'Identifier' || !allow.has(declaration.id.name) || !declaration.init) continue;
      try {
        result[declaration.id.name] = literalValue(declaration.init);
      } catch (error) {
        // Optional metadata is discarded when upstream changes it to executable syntax.
        if (optional.has(declaration.id.name)) continue;
        throw upstreamError('Fund data payload contained an unsafe value', { reason: error.message });
      }
    }
  }
  return result;
}

export function parseJsonOrJsonp(source) {
  if (typeof source !== 'string' || Buffer.byteLength(source, 'utf8') > MAX_SCRIPT_BYTES) {
    throw upstreamError('Search payload is missing or too large');
  }
  try {
    return JSON.parse(source);
  } catch {
    // Parse a single JSONP callback using the same literal-only AST evaluator.
  }

  try {
    const tree = parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
    if (tree.body.length !== 1 || tree.body[0].type !== 'ExpressionStatement') throw new Error('Expected one expression');
    const call = tree.body[0].expression;
    if (call.type !== 'CallExpression' || call.arguments.length !== 1) throw new Error('Expected one callback argument');
    return literalValue(call.arguments[0]);
  } catch (error) {
    throw upstreamError('Search service returned an invalid payload', { reason: error.message });
  }
}

