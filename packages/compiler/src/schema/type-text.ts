/**
 * How the generated module writes a type of the schema in TypeScript: a field's type and an input's, a field with
 * arguments as a method or a value it can be called for, and the types a mutation's optimistic value takes, which it
 * writes as they are needed (`optimisticTypes`).
 */
import {
  getNamedType,
  getNullableType,
  isCompositeType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  type GraphQLArgument,
  type GraphQLField,
  type GraphQLInputType,
  type GraphQLOutputType,
} from 'graphql';
import { identityFields } from '../analysis/optimistic.ts';
import type { CodegenOptions } from './codegen.ts';
import { isRequiredInput } from './schema-defaults.ts';
import type { SchemaModel } from './schema.ts';

export const BUILTIN_SCALARS: Record<string, string> = {
  ID: 'string',
  String: 'string',
  Int: 'number',
  Float: 'number',
  Boolean: 'boolean',
};

export function doc(description: string | null | undefined, deprecation: string | null | undefined, indent: string): string {
  const lines: string[] = [];
  if (description) lines.push(...description.trim().split('\n'));
  if (deprecation) lines.push(`@deprecated ${deprecation}`);
  if (!lines.length) return '';
  const safe = lines.map((line) => line.replace(/\*\//g, '*\\/'));
  if (safe.length === 1) return `${indent}/** ${safe[0]} */\n`;
  return `${indent}/**\n${safe.map((line) => `${indent} * ${line}`).join('\n')}\n${indent} */\n`;
}

/**
 * The inline type of a field's arguments, `{ size?: number; px?: number }`. With a deprecated argument, one member a
 * line and the deprecation above it as JSDoc: TypeScript takes a member's JSDoc only from the lines before it, and then
 * strikes the argument through where a call writes it (`avatar({ px: 24 })`). Members at `indent` and two more.
 */
export function argumentsType<A extends { readonly deprecationReason?: string | null | undefined }>(list: readonly A[], member: (arg: A) => string, indent: string): string {
  if (!list.some((arg) => arg.deprecationReason != null)) return `{ ${list.map(member).join('; ')} }`;
  const lines = list.flatMap((arg) => [
    ...(arg.deprecationReason != null ? [`${indent}  /** @deprecated ${arg.deprecationReason.replace(/\s*\n\s*/g, ' ').replace(/\*\//g, '*\\/')} */`] : []),
    `${indent}  ${member(arg)};`,
  ]);
  return `{\n${lines.join('\n')}\n${indent}}`;
}

export const isOptionalInput = (arg: Parameters<typeof isRequiredInput>[0]) => !isRequiredInput(arg);

export class TypeText {
  protected readonly model: SchemaModel;
  protected readonly options: CodegenOptions;
  protected readonly scalars: Record<string, string>;
  // The optimistic value of a mutation is typed per type its result can reach, so a
  // missing id, a field that is not there or a list of objects is a type error before
  // the compiler says so. A list of scalars is a plain value, replaced whole: typed as
  // the field is. A type without key fields (a payload) cannot be found on screen: only
  // its objects that lead to ones with keys can be written, none of its own values.
  protected readonly optimistic = new Map<string, string | undefined>();
  protected optimisticTypes = '';
  protected readonly values = new Map<string, string>();
  protected typedPatches = false;
  protected optionalFields = false;

  constructor(model: SchemaModel, options: CodegenOptions) {
    this.model = model;
    this.options = options;
    this.scalars = { ...BUILTIN_SCALARS, ...options.scalars };
  }

  protected scalar(name: string) {
    const { scalars } = this;
    return scalars[name] ?? 'unknown';
  }

  protected output(type: GraphQLOutputType, nullable = true): string {
    if (isNonNullType(type)) return this.output(type.ofType, false);
    let text: string;
    if (isListType(type)) {
      const inner = this.output(type.ofType);
      text = `readonly ${inner.includes(' ') ? `(${inner})` : inner}[]`;
    } else if (isScalarType(type)) {
      text = this.scalar(type.name);
    } else {
      text = type.name;
    }
    return nullable ? `${text} | null` : text;
  }

  protected input(type: GraphQLInputType, nullable = true): string {
    if (isNonNullType(type)) return this.input(type.ofType, false);
    let text: string;
    if (isListType(type)) {
      const inner = this.input(type.ofType);
      text = `readonly ${inner.includes(' ') ? `(${inner})` : inner}[]`;
    } else if (isScalarType(type)) {
      text = this.scalar(type.name);
    } else {
      text = type.name;
    }
    return nullable ? `${text} | null` : text;
  }

  protected args(list: readonly GraphQLArgument[]): string {
    const optional = list.every(isOptionalInput);
    return `args${optional ? '?' : ''}: ${argumentsType(list, (arg) => `${arg.name}${isOptionalInput(arg) ? '?' : ''}: ${this.input(arg.type)}`, '  ')}`;
  }

  /**
   * The parameter list of an executor method: the field's arguments (when it has any)
   * come first, then whatever `extra` the executor takes.
   */
  protected executorParams(def: GraphQLField<unknown, unknown>, extra: string[], argsRequired = false): string {
    if (!def.args.length) return extra.join(', ');
    let first = this.args(def.args);
    // A required parameter cannot follow an optional one.
    if (argsRequired && first.startsWith('args?: ')) first = `args: ${first.slice('args?: '.length)} | undefined`;
    return [first, ...extra].join(', ');
  }

  protected optimisticType(name: string): string | undefined {
    const { model, options, optimistic } = this;
    if (optimistic.has(name)) return optimistic.get(name);
    const alias = `$Optimistic${name}`;
    optimistic.set(name, alias);
    let text: string | undefined;
    const type = model.schema.getType(name);
    if (isObjectType(type)) {
      const keys = identityFields(model, options.keyFields ?? [], name, options.keys);
      const members = [`readonly __typename?: '${name}'`];
      for (const def of Object.values(type.getFields())) {
        const named = getNamedType(def.type);
        let value: string | undefined;
        if (keys.length && (def.args.length || (isCompositeType(named) && this.keyless(named.name)))) {
          // Under an object with key fields: a list or object of a type without them is a value (a
          // list replaced whole, an object patched), and so is a field with arguments, the same for
          // every set of them or a function of each.
          value = def.args.length && isCompositeType(named) && !this.keyless(named.name) ? undefined : this.valueOf(def);
        } else if (def.args.length) {
          continue;
        } else if (isCompositeType(named)) {
          const nested = isListType(getNullableType(def.type)) ? undefined : this.optimisticType(named.name);
          // `null` over a payload's object says nothing about objects on screen.
          value = nested && (isNonNullType(def.type) || !keys.length ? nested : `${nested} | null`);
        } else if (keys.length) {
          value = this.output(def.type);
        }
        if (value) members.push(`readonly ${def.name}${keys.includes(def.name) ? '' : '?'}: ${value}`);
      }
      // A payload that leads to no object with keys takes no optimistic value.
      if (keys.length || members.length > 1) text = `{ ${members.join('; ')} }`;
    } else {
      const members = model.possibleTypes(name).flatMap((member) => {
        const each = this.optimisticType(member);
        return each ? [`(${each} & { readonly __typename: '${member}' })`] : [];
      });
      if (members.length) text = members.join(' | ');
    }
    if (!text) {
      optimistic.set(name, undefined);
      return undefined;
    }
    this.optimisticTypes += `type ${alias} = ${text};
`;
    return alias;
  }

  /** Whether no type a value of `name` can be has key fields. */
  protected keyless(name: string) {
    const { model, options } = this;
    return (isObjectType(model.schema.getType(name)) ? [name] : model.possibleTypes(name))
        .every((member) => !identityFields(model, options.keyFields ?? [], member, options.keys).length);
  }

  /**
   * A value written in an optimistic value under an object with key fields: a type without key
   * fields with every field optional (what the queries read of it is checked by the compiler), an
   * object with them as `optimistic` takes it. A field with arguments takes the value or a
   * function of its arguments (`reactors: (args) => ({ totalCount })`).
   */
  protected valueType(name: string): string {
    const { model, values } = this;
    const known = values.get(name);
    if (known) return known;
    const alias = `$OptimisticValue${name}`;
    values.set(name, alias);
    const type = model.schema.getType(name);
    let text: string;
    if (isObjectType(type)) {
      const members = [`readonly __typename?: '${name}'`];
      for (const def of Object.values(type.getFields())) members.push(`readonly ${def.name}?: ${this.valueOf(def)}`);
      text = `{ ${members.join('; ')} }`;
    } else {
      text = model.possibleTypes(name).map((member) => `(${this.valueType(member)} & { readonly __typename: '${member}' })`).join(' | ') || 'never';
    }
    this.optimisticTypes += `type ${alias} = ${text};
`;
    return alias;
  }

  protected valueOf(def: GraphQLField<unknown, unknown>): string {
    const of = (type: GraphQLOutputType, nullable = true): string => {
      if (isNonNullType(type)) return of(type.ofType, false);
      let text: string;
      if (isListType(type)) {
        const inner = of(type.ofType);
        text = `readonly ${inner.includes(' ') ? `(${inner})` : inner}[]`;
      } else if (isCompositeType(type)) {
        text = this.keyless(type.name) ? this.valueType(type.name) : this.optimisticType(type.name) ?? this.valueType(type.name);
      } else {
        text = this.output(type, false);
      }
      return nullable ? `${text} | null` : text;
    };
    const value = of(def.type);
    if (!def.args.length) return value;
    return `${value} | ((${this.args(def.args).replace(/^args\?:/, 'args:')}) => ${value})`;
  }

  /**
   * What a mutation that returns a scalar takes as its optimistic value: objects that say
   * their type, one or an array of them (`{ __typename: 'Todo', id, done: true }`).
   */
  protected typedPatch(): string {
    this.typedPatches = true;
    return '$OptimisticPatch | readonly $OptimisticPatch[]';
  }

  protected mutationField(def: GraphQLField<unknown, unknown>): string {
    const comment = doc(def.description, def.deprecationReason, '  ');
    const named = getNamedType(def.type);
    const list = isListType(getNullableType(def.type));
    const value = isCompositeType(named) ? (list ? undefined : this.optimisticType(named.name)) : this.typedPatch();
    this.typedPatches = true;
    const params = this.executorParams(def, [`options?: $MutationOptions<${value ?? 'never'}, $Typename, $Patch | readonly $Patch[], $Ref>`]);
    // A schema type may be called `Promise`; the global one is meant.
    return `${comment}  ${def.name}(${params}): globalThis.Promise<${this.output(def.type)}>;\n`;
  }

  protected subscriptionField(def: GraphQLField<unknown, unknown>): string {
    const comment = doc(def.description, def.deprecationReason, '  ');
    // `undefined` means "no event yet", so it stays apart from a nullable payload.
    const event = this.output(def.type);
    const latest = this.executorParams(def, ['options?: $SubscriptionOptions<$Typename>']);
    // The type parameter starts with `$`, so it cannot shadow a schema type (`enum R`).
    const reducer = `reducer: (previous: $R | undefined, event: ${event}) => $R`;
    const folded = this.executorParams(def, [reducer, 'options?: $SubscriptionOptions<$Typename>'], true);
    // The reducer overload comes first: it only matches when a function is passed.
    return (
      `${comment}  ${def.name}<$R>(${folded}): $R | undefined;\n` +
      `${comment}  ${def.name}(${latest}): ${event} | undefined;\n`
    );
  }

  // A non-null field whose arguments are all optional is also its value read without
  // arguments (`country.name`, `todo.comments.length`); a nullable one stays a method,
  // since `T & function` would lose its null.
  protected field(def: GraphQLField<unknown, unknown>): string {
    const comment = doc(def.description, def.deprecationReason, '  ');
    if (def.args.length && isNonNullType(def.type) && def.args.every(isOptionalInput)) {
      this.optionalFields = true;
      const members = argumentsType(def.args, (arg) => `${arg.name}?: ${this.input(arg.type)}`, '  ');
      return `${comment}  readonly ${def.name}: $Field<${this.output(def.type)}, ${members}>;\n`;
    }
    if (def.args.length) return `${comment}  ${def.name}(${this.args(def.args)}): ${this.output(def.type)};\n`;
    return `${comment}  readonly ${def.name}: ${this.output(def.type)};\n`;
  }
}
