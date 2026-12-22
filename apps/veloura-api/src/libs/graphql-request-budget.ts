import { DocumentNode, FragmentDefinitionNode, GraphQLError, Kind, OperationDefinitionNode, SelectionNode, ValidationRule } from 'graphql';

export const GRAPHQL_BUDGET = {
  queryBytes: 32 * 1024,
  parsedTokens: 5000,
  operations: 5,
  depth: 10,
  fields: 250,
  aliases: 25,
  rootFields: 10,
  fragmentExpansions: 250,
} as const;

type Frame = { selection: SelectionNode; depth: number; chain: ReadonlySet<string> };

// Count expanded selections, not just the raw AST: repeated and nested
// fragments must not multiply work beyond the operation's budget.
function exceedsBudget(operation: OperationDefinitionNode, fragments: Map<string, FragmentDefinitionNode>): boolean {
  let fields = 0, aliases = 0, rootFields = 0, expansions = 0;
  const empty = new Set<string>();
  const stack: Frame[] = operation.selectionSet.selections.map(selection => ({ selection, depth: 1, chain: empty }));
  while (stack.length) {
    const { selection, depth, chain } = stack.pop()!;
    if (depth > GRAPHQL_BUDGET.depth) return true;
    if (selection.kind === Kind.FIELD) {
      fields++;
      if (depth === 1) rootFields++;
      if (selection.alias) aliases++;
      if (fields > GRAPHQL_BUDGET.fields || rootFields > GRAPHQL_BUDGET.rootFields || aliases > GRAPHQL_BUDGET.aliases) return true;
      if (selection.selectionSet) {
        for (const child of selection.selectionSet.selections) stack.push({ selection: child, depth: depth + 1, chain });
      }
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      for (const child of selection.selectionSet.selections) stack.push({ selection: child, depth, chain });
    } else {
      expansions++;
      if (expansions > GRAPHQL_BUDGET.fragmentExpansions) return true;
      const name = selection.name.value, fragment = fragments.get(name);
      if (!fragment) continue; // Standard schema validation reports unknown fragments.
      if (chain.has(name)) return true; // Never expand a fragment cycle.
      const nextChain = new Set(chain);
      nextChain.add(name);
      for (const child of fragment.selectionSet.selections) stack.push({ selection: child, depth, chain: nextChain });
    }
  }
  return false;
}

export const graphqlRequestBudget: ValidationRule = context => ({
  Document(document: DocumentNode) {
    const operations: OperationDefinitionNode[] = [];
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const definition of document.definitions) {
      if (definition.kind === Kind.OPERATION_DEFINITION) operations.push(definition);
      else if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
    }
    const bytes = Buffer.byteLength(document.loc?.source.body ?? '');
    if (bytes > GRAPHQL_BUDGET.queryBytes || operations.length > GRAPHQL_BUDGET.operations
      || operations.some(operation => exceedsBudget(operation, fragments))) {
      context.reportError(new GraphQLError('GraphQL request exceeds allowed complexity'));
    }
    return false; // This rule already walks the selection tree; other rules still validate.
  },
});
