// semantic.ts
import { SemanticError } from './error.ts';
const NUMERIC_TYPES = new Set(['int', 'int64', 'float', 'double', 'char', 'uint8', 'uint16', 'uint32', 'uint64']);
const INTEGER_TYPES = new Set(['int', 'int64', 'char', 'uint8', 'uint16', 'uint32', 'uint64']);
const BUILTIN_TYPES_NO_VOID = new Set(['int', 'int64', 'string', 'char', 'float', 'double', 'bool', 'uint8', 'uint16', 'uint32', 'uint64']);
const SWITCHABLE_TYPES = new Set(['int', 'int64', 'char', 'bool', 'string', 'uint8', 'uint16', 'uint32', 'uint64']);

const UNSIGNED_TYPES = new Set(['uint8', 'uint16', 'uint32', 'uint64']);
function isUnsigned(t) { return UNSIGNED_TYPES.has(t); }
function isNumeric(t) { return NUMERIC_TYPES.has(t); }
function isIntegerType(t) { return INTEGER_TYPES.has(t); }
function isArrayType(t) { return typeof t === 'string' && t.endsWith('[]'); }
function elementType(t) { return t.slice(0, -2); }
function isFnPtrType(t) { return typeof t === 'string' && t.startsWith('fn(') && t.includes(')->'); }
function parseFnPtrType(t) {
    const m = /^fn\(([^)]*)\)->(.+)$/.exec(t);
    if (!m) return null;
    const params = m[1] === '' ? [] : m[1].split(',');
    return { params, ret: m[2] };
}

function numInfo(t) {
    switch (t) {
        case 'char':   return { bits: 8,  signed: true,  isFloat: false };
        case 'uint8':  return { bits: 8,  signed: false, isFloat: false };
        case 'uint16': return { bits: 16, signed: false, isFloat: false };
        case 'int':    return { bits: 32, signed: true,  isFloat: false };
        case 'uint32': return { bits: 32, signed: false, isFloat: false };
        case 'int64':  return { bits: 64, signed: true,  isFloat: false };
        case 'uint64': return { bits: 64, signed: false, isFloat: false };
        case 'float':  return { bits: 32, signed: true,  isFloat: true };
        case 'double': return { bits: 64, signed: true,  isFloat: true };
        default:       return null;
    }
}

function promoteNumeric(a, b) {
    if (a === 'double' || b === 'double') return 'double';
    if (a === 'float'  || b === 'float')  return 'float';
    const ia = numInfo(a);
    const ib = numInfo(b);
    if (!ia || !ib) return null;
    const bits = Math.max(ia.bits, ib.bits);
    const signed = ia.signed && ib.signed;
    if (bits === 8)  return signed ? 'char' : 'uint8';
    if (bits === 16) return signed ? 'int'  : 'uint16';
    if (bits === 32) return signed ? 'int'  : 'uint32';
    return signed ? 'int64' : 'uint64';
}

class Scope {
    constructor(parent = null, kind = 'block') {
        this.symbols = new Map();
        this.parent = parent;
        this.kind = kind;
        this.fullName = null;
    }
    define(name, data) { this.symbols.set(name, data); }
    lookup(name) {
        if (this.symbols.has(name)) return this.symbols.get(name);
        if (this.parent) return this.parent.lookup(name);
        return null;
    }
    lookupCurrent(name) { return this.symbols.has(name) ? this.symbols.get(name) : null; }
    hasAnyCtor() {
        for (const key of this.symbols.keys()) {
            if (typeof key === 'string' && key.startsWith('__ctor_')) return true;
        }
        return false;
    }
}

export class SemanticAnalyzer {
    constructor(ast) {
        this.ast = ast;
        this.globalScope = new Scope(null, 'global');
        this.currentScope = this.globalScope;
        this.currentMethod = null;
        this.multiReturnCallTarget = null;
        this.currentClass = null;
        this.currentSourceFile = '';
        this.errors = [];
        this.loopDepth = 0;
        this.switchDepth = 0;
        this.usingAliasesByFile = new Map();
        this.usingWildcardsByFile = new Map();
        this.wasmExportNames = new Map();

        this.specializedClasses = new Map();
        this.pendingSpecializations = [];
        this.specializedAstNodes = [];
        this.currentTypeParams = null;
    }

    pushError(msg, node) {
        if (node && typeof node.line === 'number' && typeof node.column === 'number') {
            this.errors.push(new SemanticError(msg, node.line, node.column, node._sourceFile));
        } else {
            this.errors.push(new SemanticError(msg));
        }
    }

    splitTypeArgs(s) {
        const parts = [];
        let depth = 0, cur = '';
        for (let i = 0; i < s.length; i++) {
            const c = s[i];
            if (c === '<') depth++;
            else if (c === '>') {
                if (i > 0 && s[i - 1] === '-') { cur += c; continue; }
                depth--;
            }
            if (c === ',' && depth === 0) { parts.push(cur.trim()); cur = ''; continue; }
            cur += c;
        }
        if (cur.trim()) parts.push(cur.trim());
        return parts;
    }

    parseGenericType(typeStr) {
        if (typeof typeStr !== 'string') return null;
        typeStr = typeStr.trim();
        if (isFnPtrType(typeStr)) return null;
        const lt = typeStr.indexOf('<');
        if (lt === -1) return null;
        let depth = 0, end = -1;
        for (let i = lt; i < typeStr.length; i++) {
            const c = typeStr[i];
            if (c === '<') depth++;
            else if (c === '>') {
                if (i > 0 && typeStr[i - 1] === '-') continue;
                depth--;
                if (depth === 0) { end = i; break; }
            }
        }
        if (end !== typeStr.length - 1) return null;
        return {
            base: typeStr.slice(0, lt).trim(),
            args: this.splitTypeArgs(typeStr.slice(lt + 1, end)),
        };
    }

    substituteType(typeStr, bindings) {
        if (!typeStr) return typeStr;
        typeStr = typeStr.trim();
        if (bindings.has(typeStr)) return bindings.get(typeStr);
        if (typeStr.endsWith('[]')) return this.substituteType(typeStr.slice(0, -2), bindings) + '[]';
        if (typeStr.startsWith('fn(') && typeStr.includes(')->')) {
            const m = /^fn\(([^)]*)\)->(.+)$/.exec(typeStr);
            if (m) {
                const ps = m[1] === '' ? [] : m[1].split(',').map(p => p.trim());
                return `fn(${ps.map(p => this.substituteType(p, bindings)).join(',')})->${this.substituteType(m[2].trim(), bindings)}`;
            }
        }
        const g = this.parseGenericType(typeStr);
        if (g) {
            const newArgs = g.args.map(a => this.substituteType(a, bindings));
            return `${g.base}<${newArgs.join(',')}>`;
        }
        return typeStr;
    }

    substituteAstNode(node, bindings) {
        if (node === null || node === undefined) return node;
        if (typeof node !== 'object') return node;
        if (Array.isArray(node)) return node.map(n => this.substituteAstNode(n, bindings));

        const out = {};
        for (const key of Object.keys(node)) {
            if (key === '_sourceFile') { out[key] = node[key]; continue; }
            const val = node[key];

            if (key === 'returnTypes' && Array.isArray(val)) {
                out[key] = val.map(type => this.substituteType(type, bindings));
                continue;
            }

            if (typeof val === 'string' && (
                key === 'type' ||
                key === 'returnType' ||
                key === 'targetType' ||
                key === '_targetType' ||
                key === 'elementType' ||
                key === 'className'
            )) {
                out[key] = this.substituteType(val, bindings);
                continue;
            }

            if (key === 'line' || key === 'column' || key === 'kind') {
                out[key] = val;
                continue;
            }

            if (val && typeof val === 'object') {
                out[key] = this.substituteAstNode(val, bindings);
            } else {
                out[key] = val;
            }
        }

        if (out.base && typeof out.base === 'object' && typeof out.base.name === 'string') {
            out.base = { ...out.base, name: this.substituteType(out.base.name, bindings) };
        }

        if (out.kind === 'ClassDecl') {
            out.typeParams = [];
            out.isSpecialized = true;
        }
        return out;
    }

    methodSig(name, paramCount, paramTypes) {
        return `${name}#${paramCount}#${paramTypes.join(',')}`;
    }

    callReturnType(node, returnTypes) {
        const types = returnTypes && returnTypes.length ? returnTypes : ['void'];
        if (types.length > 1) {
            node._resolvedReturnTypes = types;
            if (types.some(type => type === 'void')) {
                this.pushError(`Una función no puede incluir 'void' entre sus resultados.`, node);
                return 'error';
            }
            if (this.multiReturnCallTarget !== node) {
                this.pushError(`La llamada devuelve múltiples resultados y solo puede usarse para inicializar destinos múltiples.`, node);
                return 'error';
            }
            return 'void';
        }
        return types[0] || 'void';
    }

    lookupMethods(classSym, name) {
        const results = [];
        const seen = new Set();
        let cur = classSym;
        while (cur) {
            for (const [key, member] of cur.scope.symbols) {
                if (member.kind !== 'MethodDecl') continue;
                if (typeof key === 'string' && key.startsWith(name + '#')) {
                    if (seen.has(key)) continue;
                    seen.add(key);
                    results.push({ member, owner: cur });
                } else if (key === name) {
                    if (seen.has('plain:' + name)) continue;
                    seen.add('plain:' + name);
                    results.push({ member, owner: cur });
                }
            }
            cur = cur.baseRef;
        }
        return results;
    }

    lookupField(classSym, name) {
        let cur = classSym;
        while (cur) {
            const m = cur.scope.lookupCurrent(name);
            if (m && (m.kind === 'FieldDecl' || m.kind === 'ConstructorDecl' || m.kind === 'DestructorDecl')) {
                return { member: m, owner: cur };
            }
            cur = cur.baseRef;
        }
        return null;
    }
// analyzeCall
    resolveOverload(candidates, argTypes, argNodes = null) {
        const matching = candidates.filter(c => {
            if (c.member.isVariadic) return true;
            if (c.member.paramCount !== argTypes.length) return false;
            for (let i = 0; i < argTypes.length; i++) {
                const at = argTypes[i];
                if (at === 'error' || at === 'any') continue;
                const pt = c.member.paramTypes[i] || 'any';
                if (pt === 'any') continue;
                const node = argNodes ? argNodes[i] : null;
                if (!this.canAssignType(pt, at, node)) return false;
            }
            return true;
        });
        if (matching.length === 0) return { status: 'not-found' };
        if (matching.length === 1) return { status: 'ok', candidate: matching[0] };
        const exact = matching.filter(c => {
            if (c.member.isVariadic) return false;
            for (let i = 0; i < argTypes.length; i++) {
                const at = argTypes[i];
                const pt = c.member.paramTypes[i] || 'any';
                if (at !== 'any' && pt !== 'any' && at !== pt) return false;
            }
            return true;
        });
        if (exact.length === 1) return { status: 'ok', candidate: exact[0] };
        return { status: 'ambiguous', candidates: exact.length ? exact : matching };
    }

    collectUsings(nodes) {
        for (const node of nodes) {
            if (node.kind === 'UsingDecl') {
                const sourceFile = node._sourceFile || '';
                if (node.isWildcard) {
                    if (!this.usingWildcardsByFile.has(sourceFile)) this.usingWildcardsByFile.set(sourceFile, []);
                    this.usingWildcardsByFile.get(sourceFile).push(node.name);
                } else {
                    if (!this.usingAliasesByFile.has(sourceFile)) this.usingAliasesByFile.set(sourceFile, new Map());
                    const shortName = node.parts[node.parts.length - 1];
                    this.usingAliasesByFile.get(sourceFile).set(shortName, node.parts.join('::'));
                }
            } else if (node.kind === 'NamespaceDecl') {
                this.collectUsings(node.body);
            }
        }
    }

    currentUsingAliases() {
        return this.usingAliasesByFile.get(this.currentSourceFile) || new Map();
    }

    currentUsingWildcards() {
        return this.usingWildcardsByFile.get(this.currentSourceFile) || [];
    }

    namespaceForScope(scope) {
        while (scope && scope.kind !== 'namespace' && scope.kind !== 'global') scope = scope.parent;
        return scope?.kind === 'namespace' ? scope.fullName : '';
    }

    isInternalAccessible(namespaceName) {
        return !!namespaceName && namespaceName === this.namespaceForScope(this.currentScope);
    }

    narrowVisibility(first, second) {
        const rank = { private: 0, internal: 1, public: 2 };
        return rank[first] <= rank[second] ? first : second;
    }

    isTypeAccessible(typeSym) {
        if (typeSym.isBuiltin) return true;
        if (typeSym.visibility === 'public') return true;
        if (typeSym.visibility === 'internal') return this.isInternalAccessible(typeSym.namespaceName);
        return !!typeSym.sourceFile && typeSym.sourceFile === this.currentSourceFile;
    }

    validateTypeAccessibility(typeName, node) {
        if (typeof typeName !== 'string') return;
        if (isFnPtrType(typeName)) {
            const fnType = parseFnPtrType(typeName);
            if (fnType) {
                for (const paramType of fnType.params) this.validateTypeAccessibility(paramType, node);
                this.validateTypeAccessibility(fnType.ret, node);
            }
            return;
        }
        if (typeName.endsWith('[]')) {
            this.validateTypeAccessibility(typeName.slice(0, -2), node);
            return;
        }
        const genericType = this.parseGenericType(typeName);
        if (genericType) {
            this.validateTypeAccessibility(genericType.base, node);
            for (const argument of genericType.args) this.validateTypeAccessibility(argument, node);
            return;
        }
        if (BUILTIN_TYPES_NO_VOID.has(typeName) || typeName === 'void' || typeName === 'ptr' || typeName === 'any') return;
        const resolvedName = this.resolveTypeName(typeName);
        const typeSym = this.lookupClassByFullName(resolvedName);
        if ((typeSym?.kind === 'ClassDecl' || typeSym?.kind === 'EnumDecl') && !this.isTypeAccessible(typeSym)) {
            this.pushError(`El tipo '${typeName}' es '${typeSym.visibility}' y no es accesible desde este namespace o archivo.`, node);
        }
    }

    validateExposedTypeAccessibility(typeName, node, visibility = 'public') {
        if (typeof typeName !== 'string') return;
        if (isFnPtrType(typeName)) {
            const fnType = parseFnPtrType(typeName);
            if (fnType) {
                for (const paramType of fnType.params) this.validateExposedTypeAccessibility(paramType, node, visibility);
                this.validateExposedTypeAccessibility(fnType.ret, node, visibility);
            }
            return;
        }
        if (typeName.endsWith('[]')) {
            this.validateExposedTypeAccessibility(typeName.slice(0, -2), node, visibility);
            return;
        }
        const genericType = this.parseGenericType(typeName);
        if (genericType) {
            this.validateExposedTypeAccessibility(genericType.base, node, visibility);
            for (const argument of genericType.args) this.validateExposedTypeAccessibility(argument, node, visibility);
            return;
        }
        if (BUILTIN_TYPES_NO_VOID.has(typeName) || typeName === 'void' || typeName === 'ptr' || typeName === 'any') return;
        const typeSym = this.lookupClassByFullName(this.resolveTypeName(typeName));
        const rank = { private: 0, internal: 1, public: 2 };
        if ((typeSym?.kind === 'ClassDecl' || typeSym?.kind === 'EnumDecl') && !typeSym.isBuiltin &&
            rank[typeSym.visibility || 'private'] < rank[visibility]) {
            this.pushError(`El tipo '${typeName}' no puede exponerse en una declaración '${visibility}' porque es '${typeSym.visibility || 'private'}'.`, node);
        }
    }
// resolveOverload(candidates, argTypes, argNodes = null) {
    canAssignType(targetType, sourceType, sourceNode = null) {
        if (targetType === 'any' || sourceType === 'any') return true;
        if (targetType === 'error' || sourceType === 'error') return true;
        if (sourceType === 'null') return true;
        if (targetType === sourceType) return true;

        if (this.parseGenericType(targetType) || this.parseGenericType(sourceType)) {
            const tg = this.parseGenericType(targetType);
            const sg = this.parseGenericType(sourceType);
            if (!tg || !sg) return false;
            if (tg.base !== sg.base) return false;
            if (tg.args.length !== sg.args.length) return false;
            for (let i = 0; i < tg.args.length; i++) {
                if (!this.canAssignType(tg.args[i], sg.args[i]) &&
                    !this.canAssignType(sg.args[i], tg.args[i])) return false;
            }
            return true;
        }

        const i32ish = (t) => t === 'ptr' || t === 'string' || t === 'int';
        if (i32ish(targetType) && i32ish(sourceType)) return true;

        if (isFnPtrType(targetType) && isFnPtrType(sourceType)) {
            const t = parseFnPtrType(targetType);
            const s = parseFnPtrType(sourceType);
            if (!t || !s) return false;
            if (t.ret !== s.ret) return false;
            if (t.params.length !== s.params.length) return false;
            for (let i = 0; i < t.params.length; i++) {
                if (t.params[i] !== s.params[i]) return false;
            }
            return true;
        }
        if (isFnPtrType(targetType) || isFnPtrType(sourceType)) return false;

        const tEnum = this.lookupEnumCanonical(targetType);
        const sEnum = this.lookupEnumCanonical(sourceType);
        if (tEnum !== null || sEnum !== null) {
            return tEnum !== null && sEnum !== null && tEnum === sEnum;
        }

        if (isArrayType(targetType) || isArrayType(sourceType)) return false;
        if (targetType === 'ptr' || sourceType === 'ptr') return false;

        const ti = numInfo(targetType);
        const si = numInfo(sourceType);
        if (ti && si) {
            if (ti.isFloat) return true;
            if (si.isFloat) return false;

            if (sourceNode && sourceNode.kind === 'NumberLiteral' && sourceNode.value !== undefined) {
                const raw = sourceNode.value;
                if (typeof raw === 'bigint') {
                    if (ti.signed) {
                        const min = -(2n ** BigInt(ti.bits - 1));
                        const max = (2n ** BigInt(ti.bits - 1)) - 1n;
                        if (raw >= min && raw <= max) return true;
                    } else {
                        const max = (2n ** BigInt(ti.bits)) - 1n;
                        if (raw >= 0n && raw <= max) return true;
                    }
                    return false;
                }
                if (typeof raw === 'number' && Number.isFinite(raw) && Number.isInteger(raw)) {
                    if (ti.signed) {
                        const min = -(2 ** (ti.bits - 1));
                        const max = (2 ** (ti.bits - 1)) - 1;
                        if (raw >= min && raw <= max) return true;
                    } else {
                        const max = (2 ** ti.bits) - 1;
                        if (raw >= 0 && raw <= max) return true;
                    }
                    return false;
                }
            }

            if (ti.bits < si.bits) return false;
            if (si.signed && !ti.signed) return false;
            return true;
        }

        const tSym = this.lookupClassByFullName(this.resolveTypeName(targetType));
        const sSym = this.lookupClassByFullName(this.resolveTypeName(sourceType));
        if (tSym && tSym.kind === 'ClassDecl' && sSym && sSym.kind === 'ClassDecl') {
            return this.isSubclassOf(sSym, tSym);
        }
        return false;
    }

    lookupEnumCanonical(typeName) {
        if (typeof typeName !== 'string') return null;
        if (isFnPtrType(typeName)) return null;
        const resolved = this.resolveTypeName(typeName);
        const sym = this.lookupClassByFullName(resolved);
        if (sym && sym.kind === 'EnumDecl') return sym.name;
        return null;
    }

    lookupClassByFullName(fullName) {
        if (typeof fullName !== 'string') return null;
        if (isFnPtrType(fullName)) return null;

        if (this.specializedClasses.has(fullName)) return this.specializedClasses.get(fullName);

        const g = this.parseGenericType(fullName);
        if (g) {
            const base = this.resolveTypeName(g.base);
            const template = this.resolveQualified(base.split('::')) || this.globalScope.lookup(base);
            if (template && template.kind === 'ClassDecl' && template.isGeneric) {
                return this.ensureSpecializedClass(base, g.args);
            }
            return null;
        }

        const aliases = this.currentUsingAliases();
        if (aliases.has(fullName)) fullName = aliases.get(fullName);
        if (!fullName.includes('::')) {
            const contextual = this.resolveQualified([fullName]);
            return contextual || this.globalScope.lookup(fullName);
        }
        const parts = fullName.split('::');
        return this.resolveQualifiedFrom(this.globalScope, parts);
    }

    resolveQualifiedFrom(startScope, parts) {
        let sym = startScope.lookupCurrent(parts[0]);
        if (!sym) return null;
        for (let i = 1; i < parts.length; i++) {
            if (!sym.scope) return null;
            sym = sym.scope.lookupCurrent(parts[i]);
            if (!sym) return null;
        }
        return sym;
    }

    resolveQualified(parts) {
        let scope = this.currentScope;
        let sym = null;
        while (scope) {
            if (scope.symbols.has(parts[0])) {
                sym = scope.symbols.get(parts[0]);
                break;
            }
            scope = scope.parent;
        }
        if (!sym) return null;
        for (let i = 1; i < parts.length; i++) {
            if (!sym.scope) return null;
            sym = sym.scope.lookupCurrent(parts[i]);
            if (!sym) return null;
        }
        return sym;
    }

    resolveTypeName(name) {
        if (this.currentTypeParams && this.currentTypeParams.size > 0 && typeof name === 'string') {
            let needsSub = false;
            for (const tp of this.currentTypeParams.keys()) {
                if (name.includes(tp)) { needsSub = true; break; }
            }
            if (needsSub) name = this.substituteType(name, this.currentTypeParams);
        }

        if (isFnPtrType(name)) return name;
        if (BUILTIN_TYPES_NO_VOID.has(name) || name === 'void' || name === 'ptr' ||
            name === 'any' || name === 'auto') return name;

        const g = this.parseGenericType(name);
        if (g) {
            const resolvedBase = this.currentUsingAliases().get(g.base) ?? g.base;
            const resolvedArgs = g.args.map(a => this.resolveTypeName(a));
            return `${resolvedBase}<${resolvedArgs.join(',')}>`;
        }

        const aliases = this.currentUsingAliases();
        if (aliases.has(name)) return aliases.get(name);
        const contextual = this.resolveQualified([name]);
        if (contextual?.kind === 'ClassDecl' || contextual?.kind === 'EnumDecl') return contextual.name;
        if (this.globalScope.lookup(name)) return name;
        for (const ns of this.currentUsingWildcards()) {
            const candidate = `${ns}::${name}`;
            if (this.lookupClassByFullName(candidate)) return candidate;
        }
        return name;
    }

    finalizeSpecializedSignatures(sym) {
        if (!sym || sym._signaturesDone) return;
        sym._signaturesDone = true;

        const previousSourceFile = this.currentSourceFile;
        const previousScope = this.currentScope;
        this.currentSourceFile = sym.node?._sourceFile || '';
        this.currentScope = sym.scope;
        try {
            if (sym.baseName) {
                const parts = sym.baseName.split('::');
                let baseSym = parts.length === 1
                    ? this.resolveQualified(parts)
                    : this.resolveQualifiedFrom(this.globalScope, parts);
                if (!baseSym) baseSym = this.lookupClassByFullName(sym.baseName);

                if (baseSym && baseSym.kind === 'ClassDecl') {
                    if (!this.isTypeAccessible(baseSym)) {
                        this.pushError(
                            `El tipo base '${sym.baseName}' es '${baseSym.visibility}' y no es accesible desde este namespace o archivo.`,
                            sym.node,
                        );
                    } else if (baseSym.isFinal) {
                        this.pushError(
                            `La clase '${sym.name}' no puede heredar de '${baseSym.name}' porque es 'final'.`,
                            sym.node,
                        );
                    } else {
                        sym.baseRef = baseSym;
                    }
                } else if (!baseSym) {
                    this.pushError(
                        `La clase base '${sym.baseName}' usada por '${sym.name}' no está declarada.`,
                        sym.node,
                    );
                }
            }

            this.registerClassSignatures(sym.node, sym);
            sym.isEffectivelyAbstract = this.computeAbstractness(sym);
        } finally {
            this.currentSourceFile = previousSourceFile;
            this.currentScope = previousScope;
        }
    }

    ensureSpecializedClass(baseName, args) {
        const key = `${baseName}<${args.join(',')}>`;
        if (this.specializedClasses.has(key)) return this.specializedClasses.get(key);

        const template = this.globalScope.lookup(baseName);
        if (!template || template.kind !== 'ClassDecl' || !template.isGeneric) {
            this.pushError(`'${baseName}' no es un tipo genérico.`, null);
            return null;
        }
        if ((template.typeParams || []).length !== args.length) {
            this.pushError(
                `'${baseName}' espera ${template.typeParams.length} argumento(s) de tipo, se pasaron ${args.length}.`,
                null,
            );
            return null;
        }

        const resolvedArgs = args.map(a => this.resolveTypeName(a));

        const bindings = new Map();
        for (let i = 0; i < template.typeParams.length; i++) {
            bindings.set(template.typeParams[i].name, resolvedArgs[i]);
        }

        for (let i = 0; i < template.typeParams.length; i++) {
            const tp = template.typeParams[i];
            if (tp.bound) {
                const boundType = this.substituteType(tp.bound, bindings);
                const argType = resolvedArgs[i];
                if (argType !== 'any' && boundType !== 'any' && !this.canAssignType(boundType, argType)) {
                    this.pushError(
                        `'${argType}' no satisface el bound '${tp.bound}' del parámetro '${tp.name}' en '${baseName}'.`,
                        null,
                    );
                }
            }
        }

        const parentScope = (template.scope && template.scope.parent) || this.globalScope;
        const scope = new Scope(parentScope, 'class');
        scope.fullName = key;

        const sym = {
            kind: 'ClassDecl',
            name: key,
            shortName: key,
            isInterface: template.isInterface,
            isAbstract: false,
            isStruct: template.isStruct,
            isFinal: !!template.isFinal,
            isEffectivelyAbstract: false,
            isGeneric: false,
            isSpecialized: true,
            templateBase: baseName,
            templateNode: template.node,
            visibility: template.visibility,
            namespaceName: template.namespaceName,
            sourceFile: template.sourceFile,
            typeArgs: resolvedArgs,
            typeParams: [],
            scope,
            baseRef: null,
            node: null,
            baseName: template.baseName ? this.substituteType(template.baseName, bindings) : null,
            baseVisibility: template.baseVisibility || null,
        };

        const syntheticNode = this.substituteAstNode(template.node, bindings);
        syntheticNode.name = key;
        sym.node = syntheticNode;
        this.specializedAstNodes.push(syntheticNode);

        this.specializedClasses.set(key, sym);
        this.finalizeSpecializedSignatures(sym);
        this.pendingSpecializations.push(sym);

        return sym;
    }

    completeSpecializationAnalysis(sym) {
        if (!sym || sym._analyzed) return;
        sym._analyzed = true;
        if (sym.node) {
            this.analyzeClassBodies(sym.node, sym);
        }
    }

    getSpecializedNodes() {
        return this.specializedAstNodes;
    }

    seedBuiltins() {
        const method = (returnType, paramTypes) => ({
            kind: 'MethodDecl', visibility: 'public', isStatic: true, isVirtual: false,
            hasBody: true, returnType, paramCount: paramTypes.length, paramTypes,
        });
        const variadic = (returnType) => ({
            kind: 'MethodDecl', visibility: 'public', isStatic: true, isVirtual: false,
            hasBody: true, returnType, paramCount: 0, paramTypes: [], isVariadic: true,
        });
        const field = (type) => ({
            kind: 'FieldDecl', visibility: 'public', isStatic: true, type,
        });
        const cls = (name, scope) => ({
            kind: 'ClassDecl', name, shortName: name, isBuiltin: true,
            isInterface: false, isAbstract: false, isEffectivelyAbstract: false,
            isStruct: false, isFinal: false, scope, baseRef: null, node: null,
        });

        const pointerScope = new Scope(this.globalScope, 'class');
        pointerScope.define('read8',   method('int',   ['ptr']));
        pointerScope.define('read16',  method('int',   ['ptr']));
        pointerScope.define('read32',  method('int',   ['ptr']));
        pointerScope.define('read64',  method('int64', ['ptr']));
        pointerScope.define('write8',  method('void',  ['ptr', 'int']));
        pointerScope.define('write16', method('void',  ['ptr', 'int']));
        pointerScope.define('write32', method('void',  ['ptr', 'int']));
        pointerScope.define('write64', method('void',  ['ptr', 'int64']));
        pointerScope.define('offset',  method('ptr',   ['ptr', 'int']));
        pointerScope.define('isNull',  method('bool',  ['ptr']));
        pointerScope.define('readFloat32',  method('float', ['ptr']));
        pointerScope.define('writeFloat32', method('void',  ['ptr', 'float']));
        this.globalScope.define('pointer', cls('pointer', pointerScope));

        const memoryScope = new Scope(this.globalScope, 'class');
        memoryScope.define('alloc',    method('ptr',  ['int']));
        memoryScope.define('realloc', method('ptr',  ['ptr', 'int']));
        memoryScope.define('free',     method('void', ['ptr']));
        memoryScope.define('copy',     method('void', ['ptr', 'ptr', 'int']));
        memoryScope.define('set',      method('void', ['ptr', 'int', 'int']));
        memoryScope.define('compare', method('int',  ['ptr', 'ptr', 'int']));
        this.globalScope.define('memory', cls('memory', memoryScope));

        const unsafeScope = new Scope(this.globalScope, 'class');
        unsafeScope.define('pointer', field('pointer'));
        unsafeScope.define('memory',  field('memory'));
        this.globalScope.define('Unsafe', cls('Unsafe', unsafeScope));

        const wasiScope = new Scope(this.globalScope, 'class');
        wasiScope.define('write',      method('void', ['string']));
        wasiScope.define('writeLine', method('void', ['string']));
        wasiScope.define('println',    variadic('void'));
        wasiScope.define('flush',      method('void', []));
        wasiScope.define('exit',       method('void', ['int']));
        wasiScope.define('readLine',   method('string', []));
        wasiScope.define('readInt',    method('int', []));
        wasiScope.define('Import', {
            kind: 'MethodDecl', visibility: 'public', isStatic: true, isVirtual: false,
            hasBody: true, returnType: 'void', paramCount: 5,
            paramTypes: ['string', 'string', 'string', 'any', 'any'],
            isVariadic: true, isImportDirective: true,
        });
        this.globalScope.define('__wasi_io', cls('__wasi_io', wasiScope));

        const systemScope = new Scope(this.globalScope, 'class');
        systemScope.define('wasi',     field('__wasi_io'));
        systemScope.define('write',    method('void', ['string']));
        systemScope.define('writeLine', method('void', ['string']));
        systemScope.define('println',   variadic('void'));
        systemScope.define('flush',    method('void', []));
        systemScope.define('exit',     method('void', ['int']));
        systemScope.define('readLine', method('string', []));
        systemScope.define('readInt',  method('int', []));
        this.globalScope.define('System', cls('System', systemScope));

        const mathScope = new Scope(this.globalScope, 'class');
        mathScope.define('abs',       method('double', ['double']));
        mathScope.define('sqrt',      method('double', ['double']));
        mathScope.define('floor',     method('double', ['double']));
        mathScope.define('ceil',      method('double', ['double']));
        mathScope.define('round',     method('double', ['double']));
        mathScope.define('trunc',     method('double', ['double']));
        mathScope.define('min',       method('double', ['double', 'double']));
        mathScope.define('max',       method('double', ['double', 'double']));
        mathScope.define('copysign',  method('double', ['double', 'double']));
        this.globalScope.define('Math', cls('Math', mathScope));

        const fileScope = new Scope(this.globalScope, 'class');
        fileScope.define('readAll',  method('string', ['string']));
        fileScope.define('writeAll', method('bool',   ['string', 'string']));
        fileScope.define('append',   method('bool',   ['string', 'string']));
        fileScope.define('exists',   method('bool',   ['string']));
        fileScope.define('writeBytes', method('bool', ['string', 'ptr', 'int']));
        fileScope.define('open', method('int', ['string', 'int']));
        fileScope.define('seek', method('bool', ['int', 'int']));
        fileScope.define('readBytes', method('int', ['int', 'ptr', 'int']));
        fileScope.define('readAt', method('int', ['int', 'int', 'ptr', 'int']));
        fileScope.define('writeAt', method('int', ['int', 'int', 'ptr', 'int']));
        fileScope.define('sync', method('bool', ['int']));
        fileScope.define('close', method('bool', ['int']));
        fileScope.define('size', method('int', ['int']));
        fileScope.define('remove', method('bool', ['string']));
        this.globalScope.define('File', cls('File', fileScope));
    }

    wrapTopLevelFields() {
        const wrap = (nodes) => {
            const members = [];
            const rest = [];
            for (const node of nodes) {
                if (node.kind === 'NamespaceDecl') {
                    node.body = wrap(node.body);
                    rest.push(node);
                } else if (node.kind === 'FieldDecl') {
                    node.isStatic = true;
                    if (!node.visibility) node.visibility = 'private';
                    members.push(node);
                } else if (node.kind === 'VarDecl') {
                    members.push({
                        kind: 'FieldDecl',
                        name: node.name,
                        type: node.type,
                        value: node.value,
                        isConst: node.isConst || false,
                        isStatic: true,
                        visibility: 'private',
                        line: node.line,
                        column: node.column,
                        _sourceFile: node._sourceFile,
                    });
                } else {
                    rest.push(node);
                }
            }
            if (members.length === 0) return nodes;

            return [{
                kind: 'ClassDecl',
                name: '\0proton_top_level_fields',
                isInterface: false,
                isAbstract: false,
                isStruct: false,
                isFinal: true,
                typeParams: [],
                base: null,
                members,
                line: members[0].line,
                column: members[0].column,
                _sourceFile: members[0]._sourceFile,
                _syntheticTopLevelFields: true,
            }, ...rest];
        };
        this.ast.body = wrap(this.ast.body);
    }

    lookupTopLevelMethods(name) {
        const aliases = this.currentUsingAliases();
        if (aliases.has(name)) {
            const aliased = this.lookupQualifiedTopLevelMethods(aliases.get(name).split('::'));
            if (aliased.length > 0) return aliased;
        }
        let scope = this.currentScope;
        while (scope) {
            if (scope.kind === 'namespace' || scope.kind === 'global') {
                const methods = [];
                for (const [key, member] of scope.symbols) {
                    if (member.kind === 'MethodDecl' && member.topLevel && key.startsWith(`${name}#`)) {
                        methods.push({ member, owner: scope, isTopLevel: true });
                    }
                }
                if (methods.length > 0) return methods;
            }
            scope = scope.parent;
        }
        const imported = [];
        for (const namespace of this.currentUsingWildcards()) {
            const sym = this.resolveQualifiedFrom(this.globalScope, namespace.split('::'));
            if (!sym?.scope) continue;
            for (const [key, member] of sym.scope.symbols) {
                if (member.kind === 'MethodDecl' && member.topLevel && key.startsWith(`${name}#`)) {
                    imported.push({ member, owner: sym.scope, isTopLevel: true });
                }
            }
        }
        const distinct = new Map();
        for (const candidate of imported) distinct.set(candidate.member.node, candidate);
        return [...distinct.values()];
    }

    lookupGlobalClassMethods(name) {
        const methods = [];
        const collect = (scope) => {
            for (const [, sym] of scope.symbols) {
                if (sym.kind === 'ClassDecl' && sym.scope && !sym.isBuiltin) {
                    methods.push(...this.lookupMethods(sym, name).filter(candidate => candidate.member.isStatic));
                } else if (sym.kind === 'NamespaceDecl' && sym.scope) {
                    collect(sym.scope);
                }
            }
        };
        collect(this.globalScope);
        return methods;
    }

    lookupGlobalClassMember(name) {
        const collect = (scope) => {
            for (const [, sym] of scope.symbols) {
                if (sym.kind === 'ClassDecl' && sym.scope && !sym.isBuiltin) {
                    const found = this.lookupMember(sym, name);
                    if (found && (found.member.kind === 'FieldDecl' || found.member.kind === 'MethodDecl') && found.member.isStatic) return found;
                } else if (sym.kind === 'NamespaceDecl' && sym.scope) {
                    const found = collect(sym.scope);
                    if (found) return found;
                }
            }
            return null;
        };
        return collect(this.globalScope);
    }

    lookupQualifiedTopLevelMethods(parts) {
        if (parts.length === 0) return [];
        const resolvedParts = [...parts];
        const aliases = this.currentUsingAliases();
        if (aliases.has(resolvedParts[0])) {
            resolvedParts.splice(0, 1, ...aliases.get(resolvedParts[0]).split('::'));
        }
        const name = resolvedParts.pop();
        if (resolvedParts.length === 0) {
            const methods = [];
            for (const [key, member] of this.globalScope.symbols) {
                if (member.kind === 'MethodDecl' && member.topLevel && key.startsWith(`${name}#`)) {
                    methods.push({ member, owner: this.globalScope, isTopLevel: true });
                }
            }
            return methods;
        }
        const namespace = this.resolveQualified(resolvedParts) ||
            this.resolveQualifiedFrom(this.globalScope, resolvedParts);
        if (!namespace || namespace.kind !== 'NamespaceDecl' || !namespace.scope) return [];
        const methods = [];
        for (const [key, member] of namespace.scope.symbols) {
            if (member.kind === 'MethodDecl' && member.topLevel && key.startsWith(`${name}#`)) {
                methods.push({ member, owner: namespace.scope, isTopLevel: true });
            }
        }
        return methods;
    }

    isTopLevelFunctionAccessible(member, _ownerScope) {
        if (member.visibility === 'public') return true;
        if (member.visibility === 'internal') {
            return this.isInternalAccessible(member.ownerNamespace || _ownerScope?.fullName || '');
        }
        return !!member.node?._sourceFile && member.node._sourceFile === this.currentSourceFile;
    }

    isWithinScope(scope, ancestor) {
        while (scope) {
            if (scope === ancestor) return true;
            scope = scope.parent;
        }
        return false;
    }

    analyze() {
        this.seedBuiltins();
        this.wrapTopLevelFields();
        this.collectUsings(this.ast.body);
        this.registerScopes(this.ast.body, this.globalScope);

        const allClasses = [];
        this.collectClassSymbols(this.globalScope, allClasses);

        for (const sym of allClasses) {
            if (sym.isGeneric) continue;
            if (!sym.baseName) continue;
            const previousSourceFile = this.currentSourceFile;
            const previousScope = this.currentScope;
            this.currentSourceFile = sym.node._sourceFile || '';
            this.currentScope = sym.scope;
            let finalBase;
            let finalBaseAccessible = false;
            try {
                const parts = sym.baseName.split('::');
                const baseSym = parts.length === 1
                    ? this.resolveQualified(parts)
                    : this.resolveQualifiedFrom(this.globalScope, parts);
                finalBase = baseSym || this.lookupClassByFullName(sym.baseName);
                finalBaseAccessible = !!finalBase && this.isTypeAccessible(finalBase);
            } finally {
                this.currentSourceFile = previousSourceFile;
                this.currentScope = previousScope;
            }
            if (!finalBase) {
                this.pushError(`La clase base '${sym.baseName}' usada por '${sym.name}' no está declarada.`, sym.node);
                continue;
            }
            if (!finalBaseAccessible) {
                this.pushError(`El tipo base '${sym.baseName}' es '${finalBase.visibility}' y no es accesible desde este namespace o archivo.`, sym.node);
                continue;
            }
            const visibilityRank = { private: 0, internal: 1, public: 2 };
            if (visibilityRank[finalBase.visibility || 'private'] < visibilityRank[sym.visibility || 'private']) {
                this.pushError(`La clase '${sym.name}' no puede exponer su tipo base '${finalBase.name}' porque es '${finalBase.visibility || 'private'}'.`, sym.node);
            }
            if (finalBase.isFinal) {
                this.pushError(`La clase '${sym.name}' no puede heredar de '${finalBase.name}' porque '${finalBase.name}' es 'final'.`, sym.node);
                sym.baseRef = null;
                continue;
            }
            sym.baseRef = finalBase;
        }

        for (const sym of allClasses) {
            if (sym.isGeneric) continue;
            const visited = new Set();
            let cur = sym;
            while (cur) {
                if (visited.has(cur.name)) {
                    this.pushError(`Ciclo de herencia detectado en la jerarquía de '${sym.name}'.`, sym.node);
                    sym.baseRef = null;
                    break;
                }
                visited.add(cur.name);
                cur = cur.baseRef;
            }
        }

        for (const sym of allClasses) {
            if (sym.isGeneric) continue;
            const previousSourceFile = this.currentSourceFile;
            const previousScope = this.currentScope;
            this.currentSourceFile = sym.node._sourceFile || '';
            this.currentScope = sym.scope;
            try {
                this.registerClassSignatures(sym.node, sym);
            } finally {
                this.currentSourceFile = previousSourceFile;
                this.currentScope = previousScope;
            }
        }
        for (const sym of allClasses) {
            if (sym.isGeneric) continue;
            sym.isEffectivelyAbstract = this.computeAbstractness(sym);
        }
        for (const sym of allClasses) {
            if (sym.isGeneric) continue;
            this.analyzeClassBodies(sym.node, sym);
        }

        this.analyzeTopLevelFunctionBodies(this.ast.body, this.globalScope);

        while (this.pendingSpecializations.length > 0) {
            const sym = this.pendingSpecializations.shift();
            this.completeSpecializationAnalysis(sym);
        }

        this.verifyEntryPoint();

        if (this.errors.length > 0) {
            const report = this.errors.map(err => err.message).join('\n');
            throw new Error(`\n--- Errores Semánticos Encontrados (${this.errors.length}) ---\n` + report);
        }
        return true;
    }

    registerScopes(nodes, scope) {
        for (const node of nodes) {
            if (node.kind === 'NamespaceDecl') {
                const existing = scope.lookupCurrent(node.name);
                if (existing) {
                    if (existing.kind === 'NamespaceDecl' && existing.scope) {
                        this.registerScopes(node.body, existing.scope);
                        continue;
                    }
                    this.pushError(`'${node.name}' ya está declarado en este ámbito.`, node);
                    continue;
                }
                const fullName = scope.kind === 'global'
                    ? node.name
                    : `${scope.fullName}::${node.name}`;
                const nsScope = new Scope(scope, 'namespace');
                nsScope.fullName = fullName;
                scope.define(node.name, {
                    kind: 'NamespaceDecl', name: fullName, shortName: node.name, scope: nsScope, node,
                });
                this.registerScopes(node.body, nsScope);
            } else if (node.kind === 'ClassDecl') {
                if (scope.lookupCurrent(node.name)) {
                    this.pushError(`'${node.name}' ya está declarado en este ámbito.`, node);
                    continue;
                }
                const fullName = scope.kind === 'global'
                    ? node.name
                    : `${scope.fullName}::${node.name}`;
                const classScope = new Scope(scope, 'class');
                classScope.fullName = fullName;
                const typeParams = node.typeParams || [];
                scope.define(node.name, {
                    kind: 'ClassDecl',
                    name: fullName,
                    shortName: node.name,
                    isInterface: !!node.isInterface,
                    isAbstract: !!node.isAbstract,
                    isStruct: !!node.isStruct,
                    isFinal: !!node.isFinal,
                    isEffectivelyAbstract: !!node.isAbstract,
                    isGeneric: typeParams.length > 0,
                    visibility: node.visibility || 'private',
                    namespaceName: this.namespaceForScope(scope),
                    sourceFile: node._sourceFile || null,
                    typeParams,
                    baseName: node.base?.name || null,
                    baseVisibility: node.base?.visibility || null,
                    scope: classScope, baseRef: null, node,
                });
            } else if (node.kind === 'EnumDecl') {
                if (scope.lookupCurrent(node.name)) {
                    this.pushError(`'${node.name}' ya está declarado en este ámbito.`, node);
                    continue;
                }
                const fullName = scope.kind === 'global'
                    ? node.name
                    : `${scope.fullName}::${node.name}`;
                const members = new Map();
                let lastValue = 0;
                for (const m of node.members) {
                    let v;
                    if (m.valueExpr) {
                        if (m.valueExpr.kind !== 'NumberLiteral') {
                            this.pushError(`El valor del miembro '${m.name}' del enum debe ser un literal numérico.`, m);
                            v = 0;
                        } else {
                            v = (typeof m.valueExpr.value === 'bigint' ? Number(m.valueExpr.value) : m.valueExpr.value) | 0;
                        }
                    } else {
                        v = lastValue;
                    }
                    members.set(m.name, v);
                    lastValue = v + 1;
                }
                scope.define(node.name, {
                    kind: 'EnumDecl',
                    name: fullName, shortName: node.name,
                    visibility: node.visibility || 'private',
                    namespaceName: this.namespaceForScope(scope),
                    sourceFile: node._sourceFile || null,
                    members, node,
                });
            } else if (node.kind === 'MethodDecl' && node._topLevelFunction) {
                const previousSourceFile = this.currentSourceFile;
                this.currentSourceFile = node._sourceFile || '';
                let paramTypes;
                const previousScope = this.currentScope;
                try {
                    this.currentScope = scope;
                    paramTypes = node.params.map(param => this.resolveTypeName(param.type || 'any'));
                    for (const param of node.params) this.validateTypeAccessibility(param.type || 'any', param);
                    const returnTypes = node.returnTypes || [node.returnType || 'void'];
                    if (returnTypes.length > 1 && returnTypes.includes('void')) {
                        this.pushError(`Una firma de retorno múltiple no puede incluir 'void'.`, node);
                    }
                    for (const type of returnTypes) this.validateTypeAccessibility(type, node);
                    const exposure = node.visibility || 'private';
                    for (const param of node.params) this.validateExposedTypeAccessibility(param.type || 'any', param, exposure);
                    for (const type of returnTypes) this.validateExposedTypeAccessibility(type, node, exposure);
                } finally {
                    this.currentSourceFile = previousSourceFile;
                    this.currentScope = previousScope;
                }
                const signature = this.methodSig(node.name, node.params.length, paramTypes);
                if (scope.lookupCurrent(signature)) {
                    this.pushError(`La función top-level '${node.name}' con esta firma ya está declarada en '${scope.fullName || 'el ámbito global'}'.`, node);
                    continue;
                }
                this.validateTopLevelWasmAttributes(node, paramTypes);
                scope.define(signature, {
                    kind: 'MethodDecl',
                    name: node.name,
                    visibility: node.visibility || 'private',
                    ownerNamespace: this.namespaceForScope(scope),
                    returnType: node.returnType || 'void',
                    returnTypes: (node.returnTypes || [node.returnType || 'void']).map(type => this.resolveTypeName(type)),
                    isStatic: true,
                    isVirtual: false,
                    hasBody: !!node.body || !!node.isExtern,
                    paramCount: paramTypes.length,
                    paramTypes,
                    topLevel: true,
                    ownerScope: scope,
                    node,
                });
            }
        }
    }

    validateTopLevelWasmAttributes(member, paramTypes) {
        const attributes = member.attributes || [];
        const imports = attributes.filter(attribute => attribute.name === 'WasmImport');
        const exports = attributes.filter(attribute => attribute.name === 'WasmExport');
        for (const attribute of attributes) {
            if (attribute.name !== 'WasmImport' && attribute.name !== 'WasmExport') {
                this.pushError(`Atributo '${attribute.name}' no reconocido.`, attribute);
            }
        }
        const stringArgs = (attribute, count) => {
            if (attribute.args.length !== count || attribute.args.some(arg => arg.kind !== 'StringLiteral')) {
                this.pushError(`${attribute.name} espera ${count} argumento(s) de texto literal.`, attribute);
                return null;
            }
            return attribute.args.map(arg => arg.value);
        };

        if (imports.length > 1 || exports.length > 1) this.pushError('Una función no puede repetir atributos WASM.', member);
        if (imports.length) {
            const values = stringArgs(imports[0], 2);
            if (values) member.wasmImport = { module: values[0], name: values[1] };
        }
        if (exports.length) {
            const attribute = exports[0];
            let exportName = member.name;
            if (attribute.args.length === 1) {
                const values = stringArgs(attribute, 1);
                if (values) exportName = values[0] || member.name;
            } else if (attribute.args.length !== 0) {
                this.pushError('WasmExport espera cero o un argumento de texto literal.', attribute);
            }
            member.wasmExport = exportName;
        }

        if (member.isExtern && !imports.length) this.pushError('Un método extern requiere [WasmImport("module", "name")].', member);
        if (!member.isExtern && imports.length) this.pushError('[WasmImport] solo puede aplicarse a una función extern.', member);
        if (member.isExtern && member.body) this.pushError('Una función extern no puede tener cuerpo.', member);
        if (member.wasmExport && member.isExtern) this.pushError('Una función extern no puede exportarse con [WasmExport].', member);
        if (member.wasmExport && !member.body) this.pushError('[WasmExport] requiere una implementación con cuerpo.', member);
        if (member.wasmExport) {
            if (['memory', '_start', 'main'].includes(member.wasmExport)) {
                this.pushError(`El nombre de export '${member.wasmExport}' está reservado por el runtime WASM.`, member);
            }
            const previous = this.wasmExportNames.get(member.wasmExport);
            if (previous) this.pushError(`El nombre de export WASM '${member.wasmExport}' ya está usado.`, member);
            else this.wasmExportNames.set(member.wasmExport, member);
        }
        if (member.isExtern || member.wasmExport) {
            const supported = new Set(['void', 'int', 'int64', 'uint8', 'uint16', 'uint32', 'uint64', 'char', 'float', 'double', 'bool', 'string', 'ptr']);
            for (const type of [...paramTypes, ...(member.returnTypes || [member.returnType || 'void']).map(t => this.resolveTypeName(t))]) {
                if (!supported.has(type)) this.pushError(`El tipo '${type}' no tiene una representación WASM externa compatible.`, member);
            }
            if ((member.returnTypes || []).length > 1) this.pushError(`Las funciones WASM importadas/exportadas no admiten todavía resultados múltiples.`, member);
            if (paramTypes.includes('void')) this.pushError(`Un parámetro WASM no puede tener tipo 'void'.`, member);
        }
    }

    analyzeTopLevelFunctionBodies(nodes, scope) {
        for (const node of nodes) {
            if (node.kind === 'NamespaceDecl') {
                const namespace = scope.lookupCurrent(node.name);
                if (namespace?.scope) this.analyzeTopLevelFunctionBodies(node.body, namespace.scope);
            } else if (node.kind === 'MethodDecl' && node._topLevelFunction && node.body) {
                const previousScope = this.currentScope;
                const previousClass = this.currentClass;
                const previousSourceFile = this.currentSourceFile;
                this.currentScope = scope;
                this.currentClass = null;
                this.currentSourceFile = node._sourceFile || '';
                try {
                    this.analyzeMethodBody(node);
                } finally {
                    this.currentScope = previousScope;
                    this.currentClass = previousClass;
                    this.currentSourceFile = previousSourceFile;
                }
            }
        }
    }

    collectClassSymbols(scope, out) {
        for (const [, sym] of scope.symbols) {
            if (sym.kind === 'ClassDecl' && !sym.isBuiltin) out.push(sym);
            else if (sym.kind === 'NamespaceDecl' && sym.scope) this.collectClassSymbols(sym.scope, out);
        }
    }

    verifyEntryPoint() {
        const findEntryModuleSource = (nodes) => {
            for (const node of nodes) {
                if (node.kind !== 'NamespaceDecl') continue;
                if (node._entryModule) return node._sourceFile || null;
                const nestedSource = findEntryModuleSource(node.body);
                if (nestedSource) return nestedSource;
            }
            return null;
        };
        const entryModuleSource = findEntryModuleSource(this.ast.body);
        const topLevelMains = [];
        const collectTopLevelMains = (nodes) => {
            for (const node of nodes) {
                if (node.kind === 'NamespaceDecl') collectTopLevelMains(node.body);
                else if (node.kind === 'MethodDecl' && node._topLevelFunction && node.name === 'main'
                    && node.body && !node.isExtern
                    && (!entryModuleSource || node._sourceFile === entryModuleSource)) topLevelMains.push(node);
            }
        };
        collectTopLevelMains(this.ast.body);

        const classMains = [];
        const collectClassMains = (scope) => {
            for (const [, sym] of scope.symbols) {
                if (sym.kind === 'ClassDecl' && sym.scope && !sym.isBuiltin && !sym.isGeneric) {
                    for (const member of sym.node.members) {
                        if (member.kind === 'MethodDecl' && member.name === 'main' && member.isStatic
                            && member.body && !member.isExtern
                            && (!entryModuleSource || member._sourceFile === entryModuleSource)) classMains.push(member);
                    }
                } else if (sym.kind === 'NamespaceDecl' && sym.scope) {
                    collectClassMains(sym.scope);
                }
            }
        };
        collectClassMains(this.globalScope);
        for (const [, sym] of this.specializedClasses) {
            if (!sym.scope) continue;
            for (const member of sym.node.members) {
                if (member.kind === 'MethodDecl' && member.name === 'main' && member.isStatic
                    && member.body && !member.isExtern
                    && (!entryModuleSource || member._sourceFile === entryModuleSource)) classMains.push(member);
            }
        }

        const candidates = [...topLevelMains, ...classMains];
        if (candidates.length === 0) {
            this.pushError("No se encontró un punto de entrada 'main(...)'.");
            return;
        }
        if (candidates.length > 1) {
            for (const candidate of candidates) {
                this.pushError("El programa debe declarar un único punto de entrada 'main(...)'.", candidate);
            }
            return;
        }

        const entryPoint = candidates[0];
        const paramTypes = entryPoint.params.map(param => this.resolveTypeName(param.type || 'any'));
        if (paramTypes.length > 1 || (paramTypes.length === 1 && paramTypes[0] !== 'string[]')) {
            this.pushError("'main' solo puede recibir cero parámetros o un parámetro 'string[]'.", entryPoint);
        }
        const returnType = this.resolveTypeName(entryPoint.returnType || 'void');
        if ((entryPoint.returnTypes || []).length > 1) this.pushError(`'main' no puede devolver múltiples resultados.`, entryPoint);
        if (returnType !== 'void' && returnType !== 'int') {
            this.pushError("'main' solo puede retornar 'void' o 'int'.", entryPoint);
        }
        entryPoint._entryPoint = true;
    }

    computeAbstractness(classSym) {
        if (classSym.isInterface) return true;
        if (classSym.isAbstract) return true;
        let cur = classSym;
        const seen = new Set();
        while (cur) {
            if (seen.has(cur.name)) break;
            seen.add(cur.name);
            for (const [key, member] of cur.scope.symbols) {
                if (member.kind !== 'MethodDecl') continue;
                if (typeof key !== 'string' || !key.includes('#')) continue;
                if (member.hasBody) continue;
                const impl = this.lookupMember(classSym, key);
                if (!impl || !impl.member.hasBody) return true;
            }
            cur = cur.baseRef;
        }
        return false;
    }

    registerClassSignatures(node, classSym) {
        const previousScope = this.currentScope;
        const previousSourceFile = this.currentSourceFile;
        this.currentScope = classSym.scope;
        this.currentSourceFile = node._sourceFile || '';
        try {
            for (const member of node.members) {
            if (member.kind === 'MethodDecl') {
                const resolvedParamTypes = member.params.map(p => this.resolveTypeName(p.type || 'any'));
                for (const param of member.params) this.validateTypeAccessibility(param.type || 'any', param);
                const memberReturnTypes = (member.returnTypes || [member.returnType || 'void'])
                    .map(type => this.resolveTypeName(type));
                if (memberReturnTypes.length > 1 && memberReturnTypes.includes('void')) {
                    this.pushError(`Una firma de retorno múltiple no puede incluir 'void'.`, member);
                }
                for (const type of memberReturnTypes) this.validateTypeAccessibility(type, member);
                const exposedVisibility = this.narrowVisibility(classSym.visibility || 'private', member.visibility || 'private');
                for (const param of member.params) this.validateExposedTypeAccessibility(param.type || 'any', param, exposedVisibility);
                for (const type of memberReturnTypes) this.validateExposedTypeAccessibility(type, member, exposedVisibility);
                const sig = this.methodSig(member.name, member.params.length, resolvedParamTypes);

                const attributes = member.attributes || [];
                const wasmImports = attributes.filter(attribute => attribute.name === 'WasmImport');
                const wasmExports = attributes.filter(attribute => attribute.name === 'WasmExport');
                for (const attribute of attributes) {
                    if (attribute.name !== 'WasmImport' && attribute.name !== 'WasmExport') {
                        this.pushError(`Atributo '${attribute.name}' no reconocido.`, attribute);
                    }
                }
                if (wasmImports.length > 1 || wasmExports.length > 1) {
                    this.pushError(`Un método no puede repetir atributos WASM.`, member);
                }

                const readStringArgs = (attribute, expectedCounts) => {
                    if (!expectedCounts.includes(attribute.args.length) ||
                        attribute.args.some(arg => arg.kind !== 'StringLiteral')) {
                        this.pushError(
                            `${attribute.name} espera ${expectedCounts.join(' o ')} argumento(s) de texto literal.`,
                            attribute,
                        );
                        return null;
                    }
                    return attribute.args.map(arg => arg.value);
                };

                if (wasmImports.length) {
                    const values = readStringArgs(wasmImports[0], [2]);
                    if (values) member.wasmImport = { module: values[0], name: values[1] };
                }
                if (wasmExports.length) {
                    const values = readStringArgs(wasmExports[0], [0, 1]);
                    if (values) member.wasmExport = values[0] || member.name;
                }

                if (member.isExtern && !wasmImports.length) {
                    this.pushError(`Un método extern requiere [WasmImport("module", "name")].`, member);
                }
                if (!member.isExtern && wasmImports.length) {
                    this.pushError(`[WasmImport] solo puede aplicarse a un método extern.`, member);
                }
                if (member.isExtern && !member.isStatic) {
                    this.pushError(`Un método extern debe ser static.`, member);
                }
                if (member.isExtern && member.body) {
                    this.pushError(`Un método extern no puede tener cuerpo.`, member);
                }
                if (member.wasmExport && member.isExtern) {
                    this.pushError(`Un método extern no puede exportarse con [WasmExport].`, member);
                }
                if (member.wasmExport && !member.body) {
                    this.pushError(`[WasmExport] requiere una implementación con cuerpo.`, member);
                }
                if ((member.isExtern || member.wasmExport) && !member.isStatic) {
                    this.pushError(`Los métodos WASM importados/exportados deben ser static.`, member);
                }
                if (member.wasmExport) {
                    if (['memory', '_start', 'main'].includes(member.wasmExport)) {
                        this.pushError(`El nombre de export '${member.wasmExport}' está reservado por el runtime WASM.`, member);
                    }
                    const prior = this.wasmExportNames.get(member.wasmExport);
                    if (prior) {
                        this.pushError(`El nombre de export WASM '${member.wasmExport}' ya está usado.`, member);
                    } else {
                        this.wasmExportNames.set(member.wasmExport, member);
                    }
                }
                if (member.isExtern || member.wasmExport) {
                    const supported = new Set(['void', 'int', 'int64', 'uint8', 'uint16', 'uint32', 'uint64', 'char', 'float', 'double', 'bool', 'string', 'ptr']);
                    for (const type of [...resolvedParamTypes, ...memberReturnTypes.map(t => this.resolveTypeName(t))]) {
                        if (!supported.has(type)) {
                            this.pushError(`El tipo '${type}' no tiene una representación WASM externa compatible.`, member);
                        }
                    }
                    if (memberReturnTypes.length > 1) this.pushError(`Los métodos WASM importados/exportados no admiten todavía resultados múltiples.`, member);
                    if (resolvedParamTypes.includes('void')) {
                        this.pushError(`Un parámetro WASM no puede tener tipo 'void'.`, member);
                    }
                }

                if (classSym.scope.lookupCurrent(sig)) {
                    this.pushError(`El método '${member.name}' con esta firma ya está declarado en '${classSym.name}'.`, member);
                    continue;
                }

                const baseCandidates = classSym.baseRef
                    ? this.lookupMethods(classSym.baseRef, member.name)
                        .filter(c => c.member.paramCount === member.params.length)
                    : [];
                const baseFound = baseCandidates.length > 0 ? baseCandidates[0] : null;
                const baseIsMethod = baseFound !== null;

                if (member.isOverride) {
                    if (!classSym.baseRef) {
                        this.pushError(`El método '${member.name}' está marcado como 'override' pero '${classSym.name}' no tiene clase base.`, member);
                    } else if (!baseIsMethod) {
                        this.pushError(`'${member.name}' está marcado como 'override' pero la clase base '${classSym.baseRef.name}' no tiene un método con esa firma.`, member);
                    } else if (!baseFound.member.isVirtual) {
                        this.pushError(`'${member.name}' está marcado como 'override' pero '${baseFound.owner.name}.${member.name}' no es 'virtual'.`, member);
                    }
                }

                const hasBody = !!member.body || !!member.isExtern;
                const implicitVirtual = baseIsMethod && baseFound.member.isVirtual;
                const isVirtual = (member.isVirtual || implicitVirtual || !hasBody) && !member.isStatic;

                if (baseIsMethod && JSON.stringify(baseFound.member.returnTypes || [baseFound.member.returnType || 'void']) !==
                    JSON.stringify(memberReturnTypes)) {
                    this.pushError(`El método '${member.name}' en '${classSym.name}' sobrescribe uno de '${baseFound.owner.name}' pero cambia el tipo de retorno.`, member);
                }

                classSym.scope.define(sig, {
                    kind: 'MethodDecl',
                    visibility: member.visibility || 'private',
                    returnType: member.returnType || 'void',
                    returnTypes: memberReturnTypes.map(type => this.resolveTypeName(type)),
                    isStatic: member.isStatic || false,
                    isVirtual, hasBody,
                    paramCount: member.params.length,
                    paramTypes: resolvedParamTypes,
                });
            } else if (member.kind === 'FieldDecl') {
                this.validateTypeAccessibility(member.type || 'any', member);
                this.validateExposedTypeAccessibility(member.type || 'any', member,
                    this.narrowVisibility(classSym.visibility || 'private', member.visibility || 'private'));
                if (classSym.scope.lookupCurrent(member.name)) {
                    this.pushError(`El campo '${member.name}' ya está declarado en '${classSym.name}'.`, member);
                } else {
                    let fieldType = member.type || 'any';
                    if (fieldType === 'auto') {
                        this.pushError(
                            `'auto' no está soportado en campos de clase. Declara el tipo explícitamente en '${classSym.name}.${member.name}'.`,
                            member,
                        );
                        fieldType = 'any';
                    }
                    classSym.scope.define(member.name, {
                        kind: 'FieldDecl',
                        visibility: member.visibility || 'private',
                        isStatic: member.isStatic || false,
                        isConst: member.isConst || false,
                        type: fieldType,
                    });
                }
            } else if (member.kind === 'ConstructorDecl') {
                const types = member.params.map(p => this.resolveTypeName(p.type || 'any'));
                for (const param of member.params) this.validateTypeAccessibility(param.type || 'any', param);
                const exposedVisibility = this.narrowVisibility(classSym.visibility || 'private', member.visibility || 'private');
                for (const param of member.params) this.validateExposedTypeAccessibility(param.type || 'any', param, exposedVisibility);
                const key = `__ctor_${member.params.length}_${types.join(',')}`;
                if (classSym.scope.lookupCurrent(key)) {
                    this.pushError(`'${classSym.name}' ya tiene un constructor con ${member.params.length} parámetro(s) de tipos (${types.join(', ')}).`, member);
                } else {
                    classSym.scope.define(key, {
                        kind: 'ConstructorDecl',
                        visibility: member.visibility || 'private',
                        paramCount: member.params.length,
                        paramTypes: types,
                    });
                }
            } else if (member.kind === 'DestructorDecl') {
                if (classSym.scope.lookupCurrent('__dtor')) {
                    this.pushError(`'${classSym.name}' ya tiene un destructor.`, member);
                } else {
                    classSym.scope.define('__dtor', {
                        kind: 'DestructorDecl',
                        visibility: member.visibility || 'private'
                    });
                }
            }
            }
        } finally {
            this.currentScope = previousScope;
            this.currentSourceFile = previousSourceFile;
        }
    }

    analyzeClassBodies(node, classSym) {
        const previousScope = this.currentScope;
        const previousClass = this.currentClass;
        const previousTypeParams = this.currentTypeParams;
        const previousSourceFile = this.currentSourceFile;
        this.currentScope = classSym.scope;
        this.currentClass = { name: classSym.name, sym: classSym, scope: classSym.scope, node };
        this.currentTypeParams = null;
        this.currentSourceFile = node._sourceFile || '';

        for (const member of node.members) {
            if (member.kind === 'MethodDecl') {
                if (member.body) this.analyzeMethodBody(member);
            }
            else if (member.kind === 'FieldDecl') this.analyzeFieldInit(member);
            else if (member.kind === 'ConstructorDecl') this.analyzeConstructorBody(node.name, member);
            else if (member.kind === 'DestructorDecl') this.analyzeDestructorBody(node.name, member);
        }

        this.currentScope = previousScope;
        this.currentClass = previousClass;
        this.currentTypeParams = previousTypeParams;
        this.currentSourceFile = previousSourceFile;
    }

    lookupLocalOnly(name) {
        let scope = this.currentScope;
        while (scope && scope.kind !== 'class' && scope.kind !== 'global' && scope.kind !== 'namespace') {
            if (scope.symbols.has(name)) return scope.symbols.get(name);
            scope = scope.parent;
        }
        return null;
    }

    lookupMember(classSym, name) {
        let cur = classSym;
        while (cur) {
            const m = cur.scope.lookupCurrent(name);
            if (m) return { member: m, owner: cur };
            cur = cur.baseRef;
        }
        const methods = this.lookupMethods(classSym, name);
        if (methods.length > 0) return methods[0];
        return null;
    }

    isSubclassOf(sub, sup) {
        let cur = sub;
        while (cur) {
            if (cur === sup) return true;
            cur = cur.baseRef;
        }
        return false;
    }

    isAccessible(member, ownerSym) {
        const vis = member.visibility || 'private';
        if (vis === 'public') return true;
        if (vis === 'internal') return this.isInternalAccessible(ownerSym.namespaceName);
        if (!this.currentClass) return false;
        const fromSym = this.currentClass.sym;
        if (fromSym === ownerSym) return true;
        if (vis === 'protected' && this.isSubclassOf(fromSym, ownerSym)) return true;
        return false;
    }

    checkStaticAccess(member, memberName, node) {
        if (!this.currentMethod || !this.currentMethod.isStatic) return true;
        if (member.isStatic) return true;
        if (member.kind === 'ConstructorDecl' || member.kind === 'ClassDecl') return true;
        this.pushError(`No se puede acceder a '${memberName}' (no estático) desde el contexto estático ${this.describeContext()}.`, node);
        return false;
    }

    checkConstWrite(target, node) {
        if (!target) return true;
        const inCtor = this.currentMethod && this.currentMethod.isCtor;

        if (target.kind === 'Identifier') {
            const local = this.lookupLocalOnly(target.name);
            if (local) {
                if (local.kind === 'Capture') {
                    this.pushError(`No se puede modificar '${target.name}': capturado por valor en lambda.`, node);
                    return false;
                }
                if (local.isConst) {
                    this.pushError(`No se puede modificar '${target.name}' porque es 'const'.`, node);
                    return false;
                }
                return true;
            }
            if (this.currentClass) {
                const found = this.lookupField(this.currentClass.sym, target.name);
                if (found && found.member.isConst && !inCtor) {
                    this.pushError(`No se puede modificar el campo 'const' '${target.name}' fuera del constructor.`, node);
                    return false;
                }
            }
            return true;
        }

        if (target.kind === 'MemberAccess') {
            const objClass = this.resolveObjectClass(target.object);
            if (objClass) {
                const found = this.lookupField(objClass.sym, target.property);
                if (found && found.member.isConst) {
                    const isThis = target.object.kind === 'ThisExpr';
                    const isNonStatic = !found.member.isStatic;
                    if (!(inCtor && isThis && isNonStatic)) {
                        this.pushError(`No se puede modificar el campo 'const' '${target.property}'.`, node);
                        return false;
                    }
                }
            }
        }

        return true;
    }

    defaultCtorStatus(classSym) {
        let cur = classSym;
        while (cur) {
            let hasAnyCtorHere = false;
            let ctor0 = null;
            for (const [key, member] of cur.scope.symbols) {
                if (member.kind !== 'ConstructorDecl') continue;
                hasAnyCtorHere = true;
                if (member.paramCount === 0) { ctor0 = member; break; }
            }
            if (hasAnyCtorHere) {
                if (!ctor0) return 'missing';
                if (!this.isAccessible(ctor0, cur)) return 'inaccessible';
                return 'ok';
            }
            cur = cur.baseRef;
        }
        return 'ok';
    }

    describeContext() {
        if (this.currentClass && this.currentMethod) {
            return `'${this.currentClass.name}.${this.currentMethod.name}'`;
        }
        if (this.currentClass) return `'${this.currentClass.name}'`;
        return `el ámbito global`;
    }

    visitNode(node) {
        if (!node) return null;
        switch (node.kind) {
            case 'Program':
                for (const c of node.body) {
                    try {
                        if (c.kind !== 'UsingDecl') this.visitNode(c);
                    } catch (e) { this.errors.push(e); }
                }
                return null;
            case 'NamespaceDecl':
                for (const c of node.body) {
                    if (c.kind !== 'UsingDecl') this.visitNode(c);
                }
                return null;
            case 'ClassDecl': case 'EnumDecl': return null;
            case 'MethodDecl':   if (node.body) this.analyzeMethodBody(node); return null;
            case 'ConstructorDecl': case 'DestructorDecl': return null;
            case 'FieldDecl':    return this.analyzeFieldDecl(node);
            case 'VarDecl':      return this.analyzeVarDecl(node);
            case 'MultiVarDecl': return this.analyzeMultiVarDecl(node);
            case 'ExprStatement': this.visitNode(node.expr); return null;
            case 'If':           return this.analyzeIf(node);
            case 'While':        return this.analyzeWhile(node);
            case 'For':          return this.analyzeFor(node);
            case 'Switch':       return this.analyzeSwitch(node);
            case 'BeginEnd':     return this.analyzeBeginEnd(node);
            case 'Return':       return this.analyzeReturn(node);
            case 'Delete':       return this.analyzeDelete(node);
            case 'Break':        return this.analyzeBreak(node);
            case 'Continue':     return this.analyzeContinue(node);
            case 'BinaryOp':     return this.analyzeBinaryOp(node);
            case 'UnaryOp':      return this.analyzeUnaryOp(node);
            case 'Ternary':      return this.analyzeTernary(node);
            case 'CastExpr':     return this.analyzeCastExpr(node);
            case 'IncrementExpr':return this.analyzeIncrementExpr(node);
            case 'AddressOfExpr':return this.analyzeAddressOfExpr(node);
            case 'Assignment':   return this.analyzeAssignment(node);
            case 'CompoundAssignment': return this.analyzeCompoundAssignment(node);
            case 'Call':         return this.analyzeCall(node);
            case 'MemberAccess': return this.analyzeMemberAccess(node);
            case 'IndexExpr':    return this.analyzeIndexExpr(node);
            case 'ThisExpr':     return this.analyzeThisExpr(node);
            case 'SuperCall':    return this.analyzeSuperCall(node);
            case 'NewExpr':      return this.analyzeNewExpr(node);
            case 'NewArrayExpr': return this.analyzeNewArrayExpr(node);
            case 'Identifier':   return this.analyzeIdentifierUse(node);
            case 'QualifiedName':return this.analyzeQualifiedName(node);
            case 'LambdaExpr':   return this.analyzeLambdaExpr(node);
            case 'ArrayLiteral': return 'any';
            case 'NullLiteral':  return 'null';
            case 'StringLiteral':return 'string';
            case 'BooleanLiteral': return 'bool';
            case 'StructLiteral':
                if (node._targetType) return node._targetType;
                this.pushError(
                    `Struct literal sin tipo objetivo. Solo es válido como inicializador de variable/campo, ` +
                    `en 'return' de struct, o como argumento a un parámetro de tipo struct.`,
                    node,
                );
                return 'error';
            case 'NumberLiteral':
                if (typeof node.value === 'bigint') {
                    if (node.isUnsigned) return 'uint64';
                    if (node.value >= 0n && node.value <= 9223372036854775807n) return 'int64';
                    if (node.value >= 0n && node.value <= 18446744073709551615n) return 'uint64';
                    return 'int64';
                }
                if (Number.isInteger(node.value)) {
                    if (node.isUnsigned) {
                        if (node.value >= 0 && node.value <= 4294967295) return 'uint32';
                        return 'uint64';
                    }
                    if (node.value >= -2147483648 && node.value <= 2147483647) return 'int';
                    if (node.value >= 0 && node.value <= 4294967295) return 'uint32';
                    return 'int64';
                }
                return node.isFloat32 ? 'float' : 'double';
            default: return null;
        }
    }

    visitExprWithTarget(node, targetType) {
        if (node && node.kind === 'StructLiteral' && !node._targetType
            && targetType && targetType !== 'void' && targetType !== 'any') {
            this.validateStructLiteral(node, targetType);
            return targetType;
        }
        return this.visitNode(node);
    }

    validateStructLiteral(node, targetType) {
        if (node._targetType) return true;
        node._targetType = targetType;

        const ci = this.lookupClassByFullName(this.resolveTypeName(targetType));
        if (!ci || ci.kind !== 'ClassDecl') {
            this.pushError(`'${targetType}' no es un tipo válido para un struct literal.`, node);
            return false;
        }
        if (!ci.isStruct) {
            this.pushError(
                `Struct literals solo son válidos para 'struct', no para clases. ` +
                `Usa 'new ${targetType}(...)' para clases.`,
                node,
            );
            return false;
        }

        const seen = new Set<string>();
        for (const f of node.fields) {
            if (seen.has(f.name)) {
                this.pushError(`Campo '${f.name}' duplicado en struct literal.`, f);
                continue;
            }
            seen.add(f.name);

            const found = this.lookupField(ci, f.name);
            if (!found) {
                this.pushError(`El campo '${f.name}' no existe en '${targetType}'.`, f);
                continue;
            }
            if (found.member.kind !== 'FieldDecl') {
                this.pushError(`'${f.name}' no es un campo en '${targetType}'.`, f);
                continue;
            }

            if (f.value.kind === 'StructLiteral' && !f.value._targetType) {
                this.validateStructLiteral(f.value, found.member.type);
                continue;
            }

            const vt = this.visitNode(f.value);
            if (vt !== 'error' && vt !== null && !this.canAssignType(found.member.type, vt)) {
                this.pushError(
                    `No se puede asignar '${vt}' al campo '${f.name}' (tipo '${found.member.type}').`,
                    f.value,
                );
            }
        }
        return true;
    }

    resolveStructLiteralArgs(args, paramTypes, structLitIndices) {
        for (const i of structLitIndices) {
            const pt = paramTypes[i];
            if (!pt || pt === 'any') {
                this.pushError(
                    `Struct literal como argumento ${i + 1} no tiene un tipo de parámetro declarado. ` +
                    `Usa una variable intermedia o un cast explícito.`,
                    args[i],
                );
                continue;
            }
            this.validateStructLiteral(args[i], pt);
        }
    }

    analyzeFieldDecl(node) { return node.type || 'any'; }

    analyzeFieldInit(node) {
        if (!node.value) return;
        const sym = this.currentScope.lookupCurrent(node.name);
        const declaredType = sym ? sym.type : (node.type || 'any');
        const valueType = this.visitExprWithTarget(node.value, declaredType);
        if (valueType && valueType !== 'error' && !this.canAssignType(declaredType, valueType, node.value)) {
            this.pushError(`No se puede inicializar el campo '${node.name}' de tipo '${declaredType}' con un valor de tipo '${valueType}'.`, node);
        }
    }
// analyzeVarDecl
    analyzeMethodBody(node) {
        const methodScope = new Scope(this.currentScope, 'method');
        const previousScope = this.currentScope;
        const previousMethod = this.currentMethod;
        const previousSourceFile = this.currentSourceFile;
        const prevLoop = this.loopDepth;
        const prevSwitch = this.switchDepth;

        this.currentScope = methodScope;
        this.currentMethod = {
            name: node.name,
            returnType: node.returnType || 'void',
            returnTypes: (node.returnTypes || [node.returnType || 'void']).map(type => this.resolveTypeName(type)),
            isStatic: node.isStatic || false,
        };
        if (node._sourceFile) this.currentSourceFile = node._sourceFile;
        this.loopDepth = 0;
        this.switchDepth = 0;

        try {
            for (const param of node.params) {
                if (methodScope.lookupCurrent(param.name)) {
                    this.pushError(`El parámetro '${param.name}' ya está definido en el método '${node.name}'.`, node);
                } else {
                    methodScope.define(param.name, {
                        kind: 'Parameter',
                        type: param.type || 'any',
                        isConst: param.isConst || false,
                    });
                }
            }
            if (node.body) this.visitNode(node.body);
        } finally {
            this.currentScope = previousScope;
            this.currentMethod = previousMethod;
            this.currentSourceFile = previousSourceFile;
            this.loopDepth = prevLoop;
            this.switchDepth = prevSwitch;
        }
    }

    analyzeConstructorBody(className, node) {
        const methodScope = new Scope(this.currentScope, 'method');
        const previousScope = this.currentScope;
        const previousMethod = this.currentMethod;
        const prevLoop = this.loopDepth;
        const prevSwitch = this.switchDepth;

        const ctorMethod = { name: className, returnType: 'void', isStatic: false, isCtor: true, superCallSeen: false };
        this.currentScope = methodScope;
        this.currentMethod = ctorMethod;
        this.loopDepth = 0;
        this.switchDepth = 0;

        try {
            for (const param of node.params) {
                if (methodScope.lookupCurrent(param.name)) {
                    this.pushError(`El parámetro '${param.name}' ya está definido en el constructor '${className}'.`, node);
                } else {
                    methodScope.define(param.name, {
                        kind: 'Parameter',
                        type: param.type || 'any',
                        isConst: param.isConst || false,
                    });
                }
            }
            if (node.body) this.visitNode(node.body);

            const baseSym = this.currentClass?.sym.baseRef;
            if (baseSym && !baseSym.isInterface && !ctorMethod.superCallSeen) {
                const status = this.defaultCtorStatus(baseSym);
                if (status === 'missing') {
                    this.pushError(`El constructor de '${className}' debe llamar explícitamente a 'super(...)' porque '${baseSym.name}' no tiene un constructor por defecto.`, node);
                } else if (status === 'inaccessible') {
                    this.pushError(`El constructor por defecto de '${baseSym.name}' no es accesible desde '${className}'.`, node);
                }
                }
        } finally {
            this.currentScope = previousScope;
            this.currentMethod = previousMethod;
            this.loopDepth = prevLoop;
            this.switchDepth = prevSwitch;
        }
    }

    analyzeDestructorBody(className, node) {
        const methodScope = new Scope(this.currentScope, 'method');
        const previousScope = this.currentScope;
        const previousMethod = this.currentMethod;
        const prevLoop = this.loopDepth;
        const prevSwitch = this.switchDepth;

        this.currentScope = methodScope;
        this.currentMethod = { name: `~${className}`, returnType: 'void', isStatic: false, isDtor: true };
        this.loopDepth = 0;
        this.switchDepth = 0;

        try {
            if (node.body) this.visitNode(node.body);
        } finally {
            this.currentScope = previousScope;
            this.currentMethod = previousMethod;
            this.loopDepth = prevLoop;
            this.switchDepth = prevSwitch;
        }
    }

    analyzeVarDecl(node) {
        const name = node.name;
        if (this.currentScope.lookupCurrent(name)) {
            this.pushError(`La variable local '${name}' ya ha sido declarada en este ámbito.`, node);
            return node.type || 'any';
        }

        const shadowedLocal = this.lookupLocalOnly(name);
        if (shadowedLocal && (shadowedLocal.isOwned || node.isOwned)) {
            this.pushError(`No se puede sombrear '${name}' cuando una de las variables es 'owned'.`, node);
            return node.type || 'any';
        }
        let declaredType = node.type || 'any';
        this.validateTypeAccessibility(declaredType, node);

        if (declaredType === 'auto') {
            this.pushError(
                `La palabra clave 'auto' no está soportada. Declara el tipo explícitamente en '${name}'.`,
                node,
            );
            this.currentScope.define(name, { kind: 'VarDecl', type: 'any', isConst: node.isConst || false });
            return 'any';
        }

        if (this.parseGenericType(declaredType)) {
            const inst = this.lookupClassByFullName(this.resolveTypeName(declaredType));
            if (!inst) {
                this.pushError(`El tipo genérico '${declaredType}' no se puede instanciar.`, node);
            }
        }

        if (isFnPtrType(declaredType)) {
            const fp = parseFnPtrType(declaredType);
            if (!fp) {
                this.pushError(`Tipo '${declaredType}' inválido.`, node);
            }
        } else if (!BUILTIN_TYPES_NO_VOID.has(declaredType) && declaredType !== 'ptr' && !declaredType.startsWith('void')
                   && !this.parseGenericType(declaredType)) {
            const stripped = declaredType.split('[')[0];
            const resolvedName = this.resolveTypeName(stripped);
            const resolved = this.lookupClassByFullName(resolvedName);
            if (!resolved && !BUILTIN_TYPES_NO_VOID.has(stripped) && stripped !== 'ptr') {
                this.pushError(`El tipo '${stripped}' no está declarado.`, node);
            }
        }

        const local = {
            kind: 'VarDecl',
            name,
            type: declaredType,
            isConst: node.isConst || false,
            isOwned: !!node.isOwned,
            ownedState: node.isOwned ? 'uninitialized' : null,
        };
        this.currentScope.define(name, local);

        if (node.isOwned) {
            if (this.currentMethod?._isLambda) {
                this.pushError(`Las variables 'owned' no se admiten dentro de lambdas todavía.`, node);
                return declaredType;
            }
            const ownedType = this.lookupClassByFullName(this.resolveTypeName(declaredType));
            if (!ownedType || ownedType.kind !== 'ClassDecl' || ownedType.isStruct || ownedType.isInterface) {
                this.pushError(`'owned' solo admite tipos de clase; '${declaredType}' no es una clase administrada.`, node);
                return declaredType;
            }
            node._resolvedOwnedType = ownedType.name;
            local.type = ownedType.name;
            if (!node.value || (node.value.kind !== 'NewExpr' && node.value.kind !== 'Identifier')) {
                this.pushError(`Una variable 'owned' debe inicializarse con 'new' o transferirse desde otra variable 'owned'.`, node);
                if (node.value) this.visitNode(node.value);
                return declaredType;
            }
            if (node.value.kind === 'Identifier') {
                const source = this.lookupLocalOnly(node.value.name);
                if (!source?.isOwned) {
                    this.pushError(`No se puede copiar '${node.value.name}' a '${name}': la fuente debe ser una variable 'owned'.`, node.value);
                    this.visitNode(node.value);
                    return declaredType;
                }
                this.ensureOwnedAvailable(source, node.value);
                node.value._ownedMoveSource = node.value.name;
            }
            const valueType = this.visitExprWithTarget(node.value, declaredType);
            if (valueType && valueType !== 'error' && this.resolveTypeName(declaredType) !== this.resolveTypeName(valueType)) {
                this.pushError(`Una variable 'owned ${declaredType}' solo puede poseer exactamente ese tipo; se obtuvo '${valueType}'.`, node);
                return declaredType;
            }
            if (node.value.kind === 'Identifier') {
                const source = this.lookupLocalOnly(node.value.name);
                if (source?.isOwned) source.ownedState = 'moved';
            }
            local.ownedState = 'valid';
            return declaredType;
        }

        if (!node.value && !declaredType.endsWith('[]') && !isFnPtrType(declaredType)) {
            const sym = this.lookupClassByFullName(this.resolveTypeName(declaredType));
            if (sym && sym.kind === 'ClassDecl' && !sym.isStruct) {
                const status = this.defaultCtorStatus(sym);
                if (status === 'missing') {
                    this.pushError(`No se puede declarar '${name}' de tipo '${declaredType}' sin inicializar: la clase no tiene constructor sin argumentos.`, node);
                } else if (status === 'inaccessible') {
                    this.pushError(`El constructor por defecto de '${declaredType}' no es accesible desde ${this.describeContext()}.`, node);
                }
            }
        }

        if (node.value) {
            this.rejectOwnedEscape(node.value, 'copiar');
            const valueType = this.visitExprWithTarget(node.value, declaredType);
            if (valueType && valueType !== 'error' && !this.canAssignType(declaredType, valueType, node.value)) {
                this.pushError(`No se puede inicializar '${name}' de tipo '${declaredType}' con un valor de tipo '${valueType}'.`, node);
            }
        }
        return declaredType;
    }

    analyzeMultiVarDecl(node) {
        if (!node.value || node.value.kind !== 'Call') {
            this.pushError(`Una declaración de destinos múltiples debe inicializarse con una llamada a función.`, node);
            return null;
        }
        const previousTarget = this.multiReturnCallTarget;
        this.multiReturnCallTarget = node.value;
        let callType;
        try { callType = this.visitNode(node.value); }
        finally { this.multiReturnCallTarget = previousTarget; }
        const returnTypes = node.value._resolvedReturnTypes;
        if (!returnTypes || returnTypes.length < 2) {
            if (callType !== 'error') this.pushError(`La llamada usada en esta declaración no devuelve múltiples resultados.`, node.value);
            return null;
        }
        if (node.declarations.length !== returnTypes.length) {
            this.pushError(`La llamada devuelve ${returnTypes.length} valores, pero se declararon ${node.declarations.length} destinos.`, node);
            return null;
        }
        const names = new Set();
        for (let i = 0; i < node.declarations.length; i++) {
            const declaration = node.declarations[i];
            if (names.has(declaration.name) || this.currentScope.lookupCurrent(declaration.name)) {
                this.pushError(`La variable local '${declaration.name}' ya ha sido declarada en este ámbito.`, node);
                continue;
            }
            names.add(declaration.name);
            const declaredType = declaration.type;
            this.validateTypeAccessibility(declaredType, node);
            const actualType = returnTypes[i];
            declaration.resolvedType = this.resolveTypeName(declaredType);
            if (declaredType === 'void' || !this.canAssignType(declaredType, actualType)) {
                this.pushError(`El resultado ${i + 1} tiene tipo '${actualType}' y no se puede asignar a '${declaredType}'.`, node);
            }
            this.currentScope.define(declaration.name, { kind: 'VarDecl', name: declaration.name, type: declaration.resolvedType });
        }
        return null;
    }
// analyzeAssignment(node) {
    analyzeIf(node) {
        const before = this.snapshotOwnedStates();
        const outcomes = [];
        for (const branch of node.branches) {
            this.restoreOwnedStates(before);
            const condType = this.visitNode(branch.condition);
            if (condType && condType !== 'error' && condType !== 'bool' && condType !== 'any') {
                this.pushError(`La condición del 'if' debe ser de tipo 'bool', se obtuvo '${condType}'.`, branch.condition);
            }
            this.currentScope = new Scope(this.currentScope, 'block');
            this.visitNode(branch.thenStmt);
            this.currentScope = this.currentScope.parent;
            outcomes.push(this.snapshotOwnedStates());
        }
        this.restoreOwnedStates(before);
        if (node.elseStmt) {
            this.currentScope = new Scope(this.currentScope, 'block');
            this.visitNode(node.elseStmt);
            this.currentScope = this.currentScope.parent;
            outcomes.push(this.snapshotOwnedStates());
        } else {
            outcomes.push(before);
        }
        this.mergeOwnedStates(outcomes);
        return null;
    }

    analyzeWhile(node) {
        const condType = this.visitNode(node.condition);
        if (condType && condType !== 'error' && condType !== 'bool' && condType !== 'any') {
            this.pushError(`La condición del 'while' debe ser de tipo 'bool', se obtuvo '${condType}'.`, node.condition);
        }
        const before = this.snapshotOwnedStates();
        this.currentScope = new Scope(this.currentScope, 'block');
        this.loopDepth++;
        try { this.visitNode(node.body); }
        finally { this.loopDepth--; this.currentScope = this.currentScope.parent; }
        this.mergeOwnedStates([before, this.snapshotOwnedStates()]);
        return null;
    }

    analyzeFor(node) {
        this.currentScope = new Scope(this.currentScope, 'block');
        this.loopDepth++;
        try {
            if (node.init) this.visitNode(node.init);
            if (node.condition) {
                const condType = this.visitNode(node.condition);
                if (condType && condType !== 'error' && condType !== 'bool' && condType !== 'any') {
                    this.pushError(`La condición del 'for' debe ser de tipo 'bool', se obtuvo '${condType}'.`, node.condition);
                }
            }
            const beforeBody = this.snapshotOwnedStates();
            this.visitNode(node.body);
            if (node.update) this.visitNode(node.update);
            this.mergeOwnedStates([beforeBody, this.snapshotOwnedStates()]);
        } finally { this.loopDepth--; this.currentScope = this.currentScope.parent; }
        return null;
    }

    analyzeSwitch(node) {
        const exprType = this.visitNode(node.expr);
        const before = this.snapshotOwnedStates();
        const outcomes = [];
        const exprSym = exprType ? this.lookupClassByFullName(this.resolveTypeName(exprType)) : null;
        const exprIsEnum = exprSym && exprSym.kind === 'EnumDecl';

        if (exprType && exprType !== 'error' && exprType !== 'any'
            && !SWITCHABLE_TYPES.has(exprType) && !exprIsEnum) {
            this.pushError(
                `La expresión de 'switch' debe ser de tipo integral, 'bool', 'string' o enum, se obtuvo '${exprType}'.`,
                node.expr
            );
        }

        const seenLiterals = new Set();
        let defaultSeen = false;

        this.switchDepth++;
        try {
            for (const c of node.cases) {
                this.restoreOwnedStates(before);
                if (c.values === null) {
                    if (defaultSeen) this.pushError(`Múltiples 'default' en el mismo 'switch'.`, c);
                    defaultSeen = true;
                } else {
                    for (const v of c.values) {
                        const vType = this.visitNode(v);
                        if (exprType !== 'any' && vType !== 'error' && vType !== 'any') {
                            if (!this.canAssignType(exprType, vType) && !this.canAssignType(vType, exprType)) {
                                this.pushError(`El 'case' de tipo '${vType}' no es compatible con el 'switch' de tipo '${exprType}'.`, v);
                            }
                        }
                        const k = v.kind;
                        if (k === 'NumberLiteral' || k === 'StringLiteral' || k === 'BooleanLiteral') {
                            const key = `${k}:${JSON.stringify(typeof v.value === 'bigint' ? v.value.toString() : v.value)}`;
                            if (seenLiterals.has(key)) this.pushError(`Valor de 'case' duplicado: ${JSON.stringify(v.value)}.`, v);
                            seenLiterals.add(key);
                        }
                    }
                }
                this.currentScope = new Scope(this.currentScope, 'block');
                try {
                    for (const stmt of c.statements) this.visitNode(stmt);
                } finally { this.currentScope = this.currentScope.parent; }
                outcomes.push(this.snapshotOwnedStates());
            }
        } finally { this.switchDepth--; }
        if (!defaultSeen) outcomes.push(before);
        this.mergeOwnedStates(outcomes);
        return null;
    }

    analyzeBeginEnd(node) {
        this.currentScope = new Scope(this.currentScope, 'block');
        for (const stmt of node.statements) this.visitNode(stmt);
        this.currentScope = this.currentScope.parent;
        return null;
    }

    analyzeBreak(node) {
        if (this.loopDepth === 0 && this.switchDepth === 0) {
            this.pushError(`'break' solo puede usarse dentro de un bucle o de un 'switch'.`, node);
        }
        return null;
    }

    analyzeContinue(node) {
        if (this.loopDepth === 0) this.pushError(`'continue' solo puede usarse dentro de un bucle.`, node);
        return null;
    }

    analyzeReturn(node) {
        const method = this.currentMethod;
        if (!method) {
            if (node.expr) this.visitNode(node.expr);
            return null;
        }

        const returnTypes = method.returnTypes || [method.returnType || 'void'];
        if (method.isCtor || method.isDtor) {
            if (node.exprs) {
                for (const expr of node.exprs) this.visitNode(expr);
                const kind = method.isCtor ? 'constructor' : 'destructor';
                this.pushError(`El ${kind} '${method.name}' no puede retornar valores.`, node);
            } else if (node.expr) {
                this.rejectOwnedEscape(node.expr, 'retornar');
                const exprType = this.visitExprWithTarget(node.expr, method.returnType);
                if (exprType !== 'error') {
                    const kind = method.isCtor ? 'constructor' : 'destructor';
                    this.pushError(`El ${kind} '${method.name}' no puede retornar un valor.`, node);
                }
            }
            return null;
        }
        if (returnTypes.length > 1) {
            if (returnTypes.includes('void')) {
                for (const expr of node.exprs || []) this.visitNode(expr);
                this.pushError(`Una función no puede incluir 'void' entre sus resultados.`, node);
                return null;
            }
            if (!node.exprs || node.expr) {
                if (node.expr) this.visitNode(node.expr);
                this.pushError(`El método '${method.name}' debe retornar ${returnTypes.length} valores entre paréntesis.`, node);
                return null;
            }
            if (node.exprs.length !== returnTypes.length) {
                for (const expr of node.exprs) this.visitNode(expr);
                this.pushError(`El método '${method.name}' debe retornar ${returnTypes.length} valores, se retornaron ${node.exprs.length}.`, node);
                return null;
            }
            for (let i = 0; i < node.exprs.length; i++) {
                const expr = node.exprs[i];
                this.rejectOwnedEscape(expr, 'retornar');
                const exprType = this.visitExprWithTarget(expr, returnTypes[i]);
                if (exprType !== 'error' && !this.canAssignType(returnTypes[i], exprType, expr)) {
                    this.pushError(`El resultado ${i + 1} de '${method.name}' debe ser '${returnTypes[i]}', pero se retornó '${exprType}'.`, expr);
                }
            }
            return null;
        }
        if (node.exprs) {
            for (const expr of node.exprs) this.visitNode(expr);
            this.pushError(`El método '${method.name}' no tiene una firma de retorno múltiple.`, node);
            return null;
        }

        let exprType = null;
        if (node.expr) {
            this.rejectOwnedEscape(node.expr, 'retornar');
            exprType = this.visitExprWithTarget(node.expr, method.returnType);
        }

        if (method.returnType === 'void') {
            if (node.expr && exprType !== 'error') {
                this.pushError(`El método '${method.name}' es de tipo 'void' pero retorna un valor de tipo '${exprType}'.`, node);
            }
        } else if (method.returnType === 'any') {
            if (node.expr && exprType && exprType !== 'error' && exprType !== 'any') {
                if (!method._inferredReturn) method._inferredReturn = exprType;
            }
        } else {
            if (!node.expr) {
                this.pushError(`El método '${method.name}' debe retornar un valor de tipo '${method.returnType}'.`, node);
            } else if (exprType !== 'error' && !this.canAssignType(method.returnType, exprType, node.expr)) {
                this.pushError(`El método '${method.name}' debe retornar '${method.returnType}', pero se retornó '${exprType}'.`, node);
            }
        }
        return null;
    }

    analyzeDelete(node) {
        const owner = this.ownedLocalFromExpr(node.target);
        if (owner && node.target.kind !== 'Identifier') {
            this.pushError(`No se puede liberar una referencia obtenida desde '${owner.name}': su vida útil depende de su propietario.`, node.target);
            return 'error';
        }
        const type = this.resolveLValueType(node.target);
        if (node.target.kind === 'Identifier') {
            const local = this.lookupLocalOnly(node.target.name);
            if (local?.isOwned) {
                this.ensureOwnedAvailable(local, node.target);
                local.ownedState = 'freed';
                node.target._isOwned = true;
            }
        }
        return type;
    }

    snapshotOwnedStates() {
        const states = new Map();
        let scope = this.currentScope;
        while (scope && scope.kind !== 'class' && scope.kind !== 'global' && scope.kind !== 'namespace') {
            for (const local of scope.symbols.values()) {
                if (local?.isOwned) states.set(local, local.ownedState);
            }
            scope = scope.parent;
        }
        return states;
    }

    restoreOwnedStates(states) {
        for (const [local, state] of states) local.ownedState = state;
    }

    mergeOwnedStates(outcomes) {
        if (outcomes.length === 0) return;
        const locals = new Set(outcomes.flatMap((states) => [...states.keys()]));
        for (const local of locals) {
            const states = outcomes.map((outcome) => outcome.get(local) ?? local.ownedState);
            local.ownedState = states.every((state) => state === states[0]) ? states[0] : 'maybe';
        }
    }

    ensureOwnedAvailable(local, node) {
        if (!local?.isOwned) return false;
        if (local.ownedState === 'valid') return true;
        const reason = local.ownedState === 'uninitialized' ? 'todavía no se inicializó' :
            local.ownedState === 'moved' ? 'se transfirió' :
            local.ownedState === 'freed' ? 'se liberó' : 'podría haberse liberado o transferido';
        this.pushError(`No se puede usar '${node.name}': su objeto ${reason}.`, node);
        return false;
    }

    rejectOwnedEscape(node, action) {
        if (!node) return;
        if (node.kind === 'Identifier') {
            const local = this.lookupLocalOnly(node.name);
            if (local?.isOwned) {
                this.ensureOwnedAvailable(local, node);
                this.pushError(`No se puede ${action} '${node.name}': la propiedad 'owned' solo puede transferirse a otra variable 'owned'.`, node);
            }
            return;
        }
        if (node.kind === 'MemberAccess') return;
        if (node.kind === 'Call') {
            for (const argument of node.args || []) this.rejectOwnedEscape(argument, action);
            return;
        }
        if (Array.isArray(node)) {
            for (const child of node) this.rejectOwnedEscape(child, action);
            return;
        }
        if (typeof node === 'object') {
            for (const [key, child] of Object.entries(node)) {
                if (key === 'kind' || key === 'line' || key === 'column' || key.startsWith('_')) continue;
                if (child && typeof child === 'object') this.rejectOwnedEscape(child, action);
            }
        }
    }

    ownedLocalFromExpr(node) {
        if (!node) return null;
        if (node.kind === 'Identifier') {
            const local = this.lookupLocalOnly(node.name);
            return local?.isOwned ? local : null;
        }
        if (node.kind === 'MemberAccess') return this.ownedLocalFromExpr(node.object);
        if (node.kind === 'IndexExpr') return this.ownedLocalFromExpr(node.array);
        return null;
    }

    isOwnedReferenceType(type) {
        if (!type || type === 'void') return false;
        if (type === 'any' || type === 'ptr' || type === 'string' || isArrayType(type) || isFnPtrType(type)) return true;
        const sym = this.lookupClassByFullName(this.resolveTypeName(type));
        return !!sym && (sym.kind === 'ClassDecl' || sym.kind === 'InterfaceDecl') && !sym.isStruct;
    }

    resolveLValueType(target) {
        if (target.kind === 'Identifier') {
            const local = this.lookupLocalOnly(target.name);
            if (local) {
                if (local.kind === 'ClassDecl') return local.name;
                return local.type || 'any';
            }
            if (this.currentClass) {
                const found = this.lookupField(this.currentClass.sym, target.name);
                if (found) {
                    if (!this.isAccessible(found.member, found.owner)) {
                        this.pushError(`El miembro '${target.name}' de la clase '${found.owner.name}' es '${found.member.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, target);
                        return 'error';
                    }
                    if (!this.checkStaticAccess(found.member, target.name, target)) return 'error';
                    return found.member.type || 'any';
                }
            }

            const globalFound = this.lookupGlobalClassMember(target.name);
            if (globalFound) {
                if (!this.isAccessible(globalFound.member, globalFound.owner)) {
                    this.pushError(`El miembro '${target.name}' de la clase '${globalFound.owner.name}' es '${globalFound.member.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, target);
                    return 'error';
                }
                if (globalFound.member.isConst) {
                    this.pushError(`No se puede modificar el campo 'const' '${target.name}'.`, target);
                    return 'error';
                }
                target._resolvedStaticField = {
                    className: globalFound.owner.name,
                    fieldName: target.name,
                };
                return globalFound.member.type || 'any';
            }
            this.pushError(`'${target.name}' no ha sido declarado.`, target);
            return 'error';
        }
        if (target.kind === 'MemberAccess') {
            if (target.object.kind === 'Identifier') {
                let nm = target.object.name;
                nm = this.currentUsingAliases().get(nm) || nm;
                const es = this.resolveQualified([nm]) || this.resolveQualifiedFrom(this.globalScope, [nm]);
                if (es && es.kind === 'EnumDecl') {
                    this.pushError(`No se puede asignar a '${target.object.name}.${target.property}': es un miembro de enum (constante).`, target);
                    return 'error';
                }
            }
            return this.analyzeMemberAccess(target, true);
        }
        if (target.kind === 'IndexExpr') return this.analyzeIndexExpr(target);
        if (target.kind === 'QualifiedName') return this.analyzeQualifiedName(target);
        this.pushError(`Expresión no asignable.`, target);
        return 'error';
    }


// analyzeIdentifierUse

    analyzeAssignment(node) {
        if (!this.checkConstWrite(node.target, node.target)) return 'error';
        const targetType = this.resolveLValueType(node.target);
        if (targetType === 'error') { this.visitNode(node.expr); return 'error'; }

        const target = node.target.kind === 'Identifier' ? this.lookupLocalOnly(node.target.name) : null;
        const source = node.expr.kind === 'Identifier' ? this.lookupLocalOnly(node.expr.name) : null;
        const owner = node.target.kind === 'MemberAccess' || node.target.kind === 'IndexExpr'
            ? this.ownedLocalFromExpr(node.target)
            : null;
        if (owner && this.isOwnedReferenceType(targetType)) {
            this.pushError(`No se puede almacenar '${targetType}' dentro de '${owner.name}': la propiedad anidada no está soportada.`, node.target);
            this.visitNode(node.expr);
            return 'error';
        }
        if (source?.isOwned && !target?.isOwned) {
            this.pushError(`No se puede copiar '${node.expr.name}': el valor 'owned' debe moverse a otra variable 'owned' o liberarse.`, node.expr);
            this.ensureOwnedAvailable(source, node.expr);
            return 'error';
        }
        if (target?.isOwned) {
            if (target.ownedState === 'valid' || target.ownedState === 'maybe') {
                this.pushError(`No se puede sobrescribir '${node.target.name}' mientras todavía posee un objeto. Libéralo primero.`, node.target);
                if (source?.isOwned) this.ensureOwnedAvailable(source, node.expr);
                else this.visitNode(node.expr);
                return 'error';
            }
            if (node.expr.kind !== 'NewExpr' && !source?.isOwned) {
                this.pushError(`Una variable 'owned' solo puede recibir un objeto creado con 'new' o movido desde otra variable 'owned'.`, node.expr);
                this.visitNode(node.expr);
                return 'error';
            }
            if (source?.isOwned) {
                this.ensureOwnedAvailable(source, node.expr);
                node.expr._ownedMoveSource = node.expr.name;
            }
            const valueType = this.visitExprWithTarget(node.expr, target.type);
            if (valueType && valueType !== 'error' && this.resolveTypeName(target.type) !== this.resolveTypeName(valueType)) {
                this.pushError(`Una variable 'owned ${target.type}' solo puede poseer exactamente ese tipo; se obtuvo '${valueType}'.`, node.target);
                return 'error';
            }
            if (source?.isOwned) source.ownedState = 'moved';
            target.ownedState = 'valid';
            return targetType;
        }

        this.rejectOwnedEscape(node.expr, 'copiar');
        const valueType = this.visitExprWithTarget(node.expr, targetType);

        if (valueType && valueType !== 'error' && !this.canAssignType(targetType, valueType, node.expr)) {
            this.pushError(`No se puede asignar '${valueType}' a un lvalue de tipo '${targetType}'.`, node.target);
            return 'error';
        }
        return targetType;
    }
// analyzeReturn
    analyzeCompoundAssignment(node) {
        if (!this.checkConstWrite(node.target, node.target)) return 'error';
        const targetType = this.resolveLValueType(node.target);
        if (targetType === 'error') { this.visitNode(node.expr); return 'error'; }
        const valueType = this.visitNode(node.expr);
        if (valueType === 'error') return 'error';
        const resultType = this.applyBinaryOp(node.binOp, targetType, valueType, node);
        if (resultType === 'error') return 'error';
        if (resultType !== 'any' && !this.canAssignType(targetType, resultType)) {
            this.pushError(`El resultado de '${node.op}' es de tipo '${resultType}', que no es asignable al lvalue de tipo '${targetType}'.`, node.target);
            return 'error';
        }
        return targetType;
    }

    analyzeAddressOfExpr(node) {
        this.resolveLValueType(node.target);
        const owner = this.ownedLocalFromExpr(node.target);
        if (owner) {
            this.ensureOwnedAvailable(owner, node.target);
            this.pushError(`No se puede obtener un puntero sin propietario desde '${owner.name}'.`, node);
        }
        return 'ptr';
    }

    analyzeIndexExpr(node) {
        const arrType = this.visitNode(node.array);
        const idxType = this.visitNode(node.index);
        if (arrType === 'error' || idxType === 'error') return 'error';
        if (arrType === 'any') return 'any';
        if (!isArrayType(arrType)) {
            this.pushError(`No se puede indexar un valor de tipo '${arrType}'; se esperaba un array.`, node);
            return 'error';
        }
        if (!INTEGER_TYPES.has(idxType) && idxType !== 'any') {
            this.pushError(`El índice de un array debe ser entero, se obtuvo '${idxType}'.`, node.index);
        }
        return elementType(arrType);
    }

    analyzeThisExpr(node) {
        if (!this.currentClass) {
            this.pushError(`'this' solo puede usarse dentro de un método de una clase.`, node);
            return 'error';
        }
        if (this.currentMethod && (this.currentMethod.isStatic || this.currentMethod.name === '<lambda>')) {
            this.pushError(`'this' no puede usarse dentro de un método 'static' o lambda (${this.describeContext()}).`, node);
            return 'error';
        }
        return this.currentClass.name;
    }

    analyzeSuperCall(node) {
        if (!this.currentMethod || !this.currentMethod.isCtor) {
            for (const a of node.args) this.visitNode(a);
            this.pushError(`'super(...)' solo puede usarse dentro de un constructor.`, node);
            return 'void';
        }
        if (!this.currentClass || !this.currentClass.sym.baseRef) {
            for (const a of node.args) this.visitNode(a);
            this.pushError(`La clase '${this.currentClass?.name ?? '?'}' no tiene clase base, no se puede llamar a 'super(...)'.`, node);
            return 'void';
        }
        const baseSym = this.currentClass.sym.baseRef;
        if (baseSym.isInterface) {
            for (const a of node.args) this.visitNode(a);
            this.pushError(`'${baseSym.name}' es una interface y no tiene constructores.`, node);
            return 'void';
        }
        if (this.currentMethod.superCallSeen) {
            for (const a of node.args) this.visitNode(a);
            this.pushError(`Ya se ha llamado a 'super(...)' previamente en este constructor.`, node);
            return 'void';
        }
        this.currentMethod.superCallSeen = true;

        const structLitIndices: number[] = [];
        const argTypes = node.args.map((a, i) => {
            if (a.kind === 'StructLiteral' && !a._targetType) {
                structLitIndices.push(i);
                return 'any';
            }
            return this.visitNode(a);
        });
        if (argTypes.some(t => t === 'error')) return 'void';

        const candidates = [];
        for (const [key, member] of baseSym.scope.symbols) {
            if (member.kind === 'ConstructorDecl' && member.paramCount === node.args.length) {
                candidates.push({ member, owner: baseSym });
            }
        }
        const resolved = this.resolveOverload(candidates, argTypes, node.args);
        if (resolved.status !== 'ok') {
            this.pushError(`La clase base '${baseSym.name}' no tiene un constructor compatible con (${argTypes.join(', ')})${resolved.status === 'ambiguous' ? ' — llamada ambigua' : ''}.`, node);
            return 'void';
        }
        if (!this.isAccessible(resolved.candidate.member, baseSym)) {
            this.pushError(`El constructor de '${baseSym.name}' es '${resolved.candidate.member.visibility}' y no es accesible desde ${this.describeContext()}.`, node);
            return 'void';
        }
        if (structLitIndices.length > 0) {
            this.resolveStructLiteralArgs(node.args, resolved.candidate.member.paramTypes, structLitIndices);
        }
        return 'void';
    }

    resolveObjectClass(objectExpr) {
        if (objectExpr.kind === 'ThisExpr') {
            if (!this.currentClass) return null;
            if (this.currentMethod && this.currentMethod.isStatic) {
                this.pushError(`'this' no puede usarse dentro de un método 'static' (${this.describeContext()}).`, objectExpr);
                return null;
            }
            return { className: this.currentClass.name, sym: this.currentClass.sym };
        }

        if (objectExpr.kind === 'Identifier') {
            const local = this.lookupLocalOnly(objectExpr.name);
            if (local) {
                if (local.isOwned) this.ensureOwnedAvailable(local, objectExpr);
                const typeName = local.kind === 'ClassDecl' ? local.name : (local.type || 'any');
                if (typeName && typeName !== 'any' && typeName !== 'error') {
                    const classSym = this.lookupClassByFullName(this.resolveTypeName(typeName));
                    if (classSym && classSym.kind === 'ClassDecl') {
                        return { className: classSym.name, sym: classSym };
                    }
                }
                return null;
            }
            if (this.currentClass) {
                const found = this.lookupField(this.currentClass.sym, objectExpr.name);
                if (found) {
                    const typeName = found.member.type || 'any';
                    if (typeName && typeName !== 'any' && typeName !== 'error') {
                        const classSym = this.lookupClassByFullName(this.resolveTypeName(typeName));
                        if (classSym && classSym.kind === 'ClassDecl') {
                            return { className: classSym.name, sym: classSym };
                        }
                    }
                    return null;
                }
                const qualified = this.resolveQualified([objectExpr.name]) ||
                    this.resolveQualifiedFrom(this.globalScope, [objectExpr.name]);
                if (qualified && qualified.kind === 'ClassDecl') {
                    return { className: qualified.name, sym: qualified };
                }
            }
            const globalFound = this.lookupGlobalClassMember(objectExpr.name);
            if (globalFound && globalFound.member.kind === 'FieldDecl') {
                const typeName = globalFound.member.type || 'any';
                if (typeName && typeName !== 'any' && typeName !== 'error' && typeName !== 'auto') {
                    const classSym = this.lookupClassByFullName(this.resolveTypeName(typeName));
                    if (classSym && classSym.kind === 'ClassDecl') {
                        return { className: classSym.name, sym: classSym };
                    }
                }
                return null;
            }
        }

        let objType = null;
        if (objectExpr.kind === 'Identifier') {
            let name = objectExpr.name;
            const alias = this.currentUsingAliases().get(name);
            if (alias) name = alias;
            else if (!name.includes('::')) {
                for (const ns of this.currentUsingWildcards()) {
                    const candidate = `${ns}::${name}`;
                    if (this.lookupClassByFullName(candidate)) {
                        name = candidate;
                        break;
                    }
                }
            }
            objType = name;
        } else {
            objType = this.visitNode(objectExpr);
        }

        if (objType === 'error') return null;
        const classSym = this.lookupClassByFullName(objType);
        if (!classSym || classSym.kind !== 'ClassDecl') return null;
        return { className: objType, sym: classSym };
    }
// analyzeReturn
    analyzeMemberAccess(node, allowOwnedFieldWrite = false) {
        if (node.property === 'length') {
            const objType = this.visitNode(node.object);
            if (objType === 'string' || isArrayType(objType)) return 'int';
            if (objType === 'error') return 'error';
        }

        if (node.object.kind === 'Identifier' && !this.lookupLocalOnly(node.object.name)) {
            let nsName = node.object.name;
            nsName = this.currentUsingAliases().get(nsName) || nsName;
            const nsSym = this.currentScope.lookup(nsName) || this.globalScope.lookup(nsName);
            if (nsSym && nsSym.kind === 'NamespaceDecl' && nsSym.scope) {
                const inner = nsSym.scope.lookupCurrent(node.property);
                if (!inner) {
                    this.pushError(`El namespace '${node.object.name}' no tiene el miembro '${node.property}'.`, node);
                    return 'error';
                }
                if (inner.kind === 'ClassDecl' || inner.kind === 'EnumDecl' || inner.kind === 'NamespaceDecl') {
                    if ((inner.kind === 'ClassDecl' || inner.kind === 'EnumDecl') && !this.isTypeAccessible(inner)) {
                        this.pushError(`El tipo '${inner.name}' es '${inner.visibility}' y no es accesible desde este namespace o archivo.`, node);
                        return 'error';
                    }
                    return inner.name;
                }
                if (inner.kind === 'MethodDecl') return inner.returnType || 'any';
                if (inner.kind === 'FieldDecl') return inner.type || 'any';
            }
        }

        if (node.object.kind === 'Identifier') {
            let name = node.object.name;
            name = this.currentUsingAliases().get(name) || name;
            const enumSym = this.resolveQualified([name]) || this.resolveQualifiedFrom(this.globalScope, [name]);
            if (enumSym && enumSym.kind === 'EnumDecl') {
                if (!this.isTypeAccessible(enumSym)) {
                    this.pushError(`El tipo '${enumSym.name}' es '${enumSym.visibility}' y no es accesible desde este namespace o archivo.`, node);
                    return 'error';
                }
                if (!enumSym.members.has(node.property)) {
                    this.pushError(`El enum '${enumSym.name}' no tiene el miembro '${node.property}'.`, node);
                    return 'error';
                }
                return enumSym.name;
            }
        }

        const objClass = this.resolveObjectClass(node.object);
        if (!objClass) {
            if (node.object.kind === 'ThisExpr') return 'error';
            const objType = this.visitNode(node.object);
            if (objType !== 'error') {
                this.pushError(`El tipo '${objType}' no es una clase, no se puede acceder al miembro '${node.property}'.`, node);
            }
            return 'error';
        }
        const found = this.lookupField(objClass.sym, node.property);
        if (!found) {
            this.pushError(`La clase '${objClass.className}' no tiene un miembro llamado '${node.property}'.`, node);
            return 'error';
        }
        if (!this.isAccessible(found.member, found.owner)) {
            this.pushError(`El miembro '${node.property}' de la clase '${found.owner.name}' es '${found.member.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, node);
            return 'error';
        }
        // El codegen no resuelve nombres cortos de clases dentro de namespaces.
        if (found.member.kind === 'FieldDecl' && found.member.isStatic) {
            node._resolvedStaticField = { className: found.owner.name, fieldName: node.property };
        }
        const memberType = found.member.type || 'any';
        const owner = this.ownedLocalFromExpr(node.object);
        if (owner && this.isOwnedReferenceType(memberType) && !allowOwnedFieldWrite) {
            this.pushError(`No se puede obtener '${memberType}' desde '${owner.name}': la referencia podría sobrevivir al propietario.`, node);
            return 'error';
        }
        return memberType;
    }

    analyzeCall(node) {
        const callee = node.callee;
        const args = node.args || [];

        if (callee.kind === 'MemberAccess' && callee.property === 'Import'
            && callee.object.kind === 'MemberAccess' && callee.object.property === 'wasi'
            && callee.object.object.kind === 'Identifier' && callee.object.object.name === 'System') {
            return this.analyzeImportDirective(args, node);
        }

        const structLitIndices: number[] = [];
        const argTypes = args.map((a, i) => {
            this.rejectOwnedEscape(a, 'pasar como argumento');
            if (a.kind === 'StructLiteral' && !a._targetType) {
                structLitIndices.push(i);
                return 'any';
            }
            return this.visitNode(a);
        });
        if (argTypes.some(t => t === 'error')) return 'error';

        if (callee.kind === 'QualifiedName') {
            const topLevelCandidates = this.lookupQualifiedTopLevelMethods(callee.parts);
            if (topLevelCandidates.length > 0) {
                const resolved = this.resolveOverload(topLevelCandidates, argTypes, args);
                if (resolved.status !== 'ok') {
                    this.pushError(resolved.status === 'ambiguous'
                        ? `Llamada a '${callee.parts.join('::')}' ambigua: múltiples sobrecargas compatibles.`
                        : `No hay sobrecarga de '${callee.parts.join('::')}' compatible con (${argTypes.join(', ')}).`, node);
                    return 'error';
                }
                const candidate = resolved.candidate;
                if (!this.isTopLevelFunctionAccessible(candidate.member, candidate.owner)) {
                    this.pushError(`La función '${callee.parts.join('::')}' es '${candidate.member.visibility}' y no es accesible desde ${this.describeContext()}.`, callee);
                    return 'error';
                }
                node._resolvedTopLevelFunction = candidate.member.node;
                if (structLitIndices.length > 0) this.resolveStructLiteralArgs(args, candidate.member.paramTypes, structLitIndices);
                return this.callReturnType(node, candidate.member.returnTypes || [candidate.member.returnType || 'any']);
            }
            const sym = this.resolveQualified(callee.parts) ||
                        this.resolveQualifiedFrom(this.globalScope, callee.parts);
            if (!sym) {
                this.pushError(`Llamada a '${callee.parts.join('::')}()' no declarada.`, callee);
                return 'error';
            }
            if (sym.kind !== 'MethodDecl') {
                this.pushError(`'${callee.parts.join('::')}' no es un método o función.`, callee);
                return 'error';
            }
            if (sym.topLevel) {
                const ownerScope = this.resolveQualified(callee.parts.slice(0, -1))?.scope || this.globalScope;
                if (!this.isTopLevelFunctionAccessible(sym, ownerScope)) {
                    this.pushError(`La función '${callee.parts.join('::')}' es '${sym.visibility}' y no es accesible desde ${this.describeContext()}.`, callee);
                    return 'error';
                }
                node._resolvedTopLevelFunction = sym.node;
                if (structLitIndices.length > 0) this.resolveStructLiteralArgs(args, sym.paramTypes || [], structLitIndices);
                return this.callReturnType(node, sym.returnTypes || [sym.returnType || 'any']);
            }
            if (!sym.isVariadic && sym.paramCount !== undefined && sym.paramCount !== args.length) {
                this.pushError(`'${callee.parts.join('::')}' espera ${sym.paramCount} argumento(s), se pasaron ${args.length}.`, node);
            }
            if (structLitIndices.length > 0) {
                this.resolveStructLiteralArgs(args, sym.paramTypes || [], structLitIndices);
            }
            return this.callReturnType(node, sym.returnTypes || [sym.returnType || 'any']);
        }

        if (callee.kind === 'Identifier') {
            const local = this.lookupLocalOnly(callee.name);
            if (local && isFnPtrType(local.type)) {
                const fp = parseFnPtrType(local.type);
                if (!fp) {
                    this.pushError(`Tipo '${local.type}' inválido.`, callee);
                    return 'error';
                }
                if (fp.params.length !== args.length) {
                    this.pushError(`'${callee.name}' espera ${fp.params.length} argumento(s), se pasaron ${args.length}.`, node);
                    return 'error';
                }
                for (let i = 0; i < args.length; i++) {
                    if (argTypes[i] !== 'error' && !this.canAssignType(fp.params[i], argTypes[i])) {
                        this.pushError(`Argumento ${i + 1} de '${callee.name}': esperaba '${fp.params[i]}', se pasó '${argTypes[i]}'.`, args[i]);
                    }
                }
                if (structLitIndices.length > 0) {
                    this.resolveStructLiteralArgs(args, fp.params, structLitIndices);
                }
                return fp.ret;
            }
            if (local) {
                this.pushError(`'${callee.name}' no es un método o función.`, callee);
                return 'error';
            }

            const candidates = [];
            if (this.currentClass) {
                candidates.push(...this.lookupMethods(this.currentClass.sym, callee.name));
            }
            const topLevelCandidates = this.lookupTopLevelMethods(callee.name);
            candidates.push(...topLevelCandidates);
            candidates.push(...this.lookupGlobalClassMethods(callee.name));

            const uniqueCandidates = new Map();
            for (const candidate of candidates) {
                const key = candidate.member.node || candidate.member;
                if (!uniqueCandidates.has(key)) uniqueCandidates.set(key, candidate);
            }
            candidates.splice(0, candidates.length, ...uniqueCandidates.values());

            if (candidates.length === 0) {
                this.pushError(`Llamada a '${callee.name}()' no declarada.`, callee);
                return 'error';
            }

            const resolved = this.resolveOverload(candidates, argTypes, args);
            if (resolved.status === 'not-found') {
                this.pushError(`No hay sobrecarga de '${callee.name}' compatible con (${argTypes.join(', ')}).`, node);
                return 'error';
            }
            if (resolved.status === 'ambiguous') {
                this.pushError(`Llamada a '${callee.name}' ambigua: múltiples sobrecargas compatibles.`, node);
                return 'error';
            }
            const m = resolved.candidate.member;
            if (resolved.candidate.isTopLevel) {
                if (!this.isTopLevelFunctionAccessible(m, resolved.candidate.owner)) {
                    this.pushError(`La función '${callee.name}' es '${m.visibility}' y no es accesible desde ${this.describeContext()}.`, callee);
                    return 'error';
                }
                node._resolvedTopLevelFunction = m.node;
                if (structLitIndices.length > 0) this.resolveStructLiteralArgs(args, m.paramTypes, structLitIndices);
                return this.callReturnType(node, m.returnTypes || [m.returnType || 'any']);
            }
            if (resolved.candidate.owner) {
                if (!this.isAccessible(m, resolved.candidate.owner)) {
                    this.pushError(`El método '${callee.name}' de '${resolved.candidate.owner.name}' es '${m.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, callee);
                    return 'error';
                }
                if (!this.checkStaticAccess(m, callee.name, callee)) return 'error';
                node._resolvedMethodSig = this.methodSig(callee.name, m.paramCount, m.paramTypes);
                node._resolvedMethodClass = resolved.candidate.owner.name;
            } else {
                node._resolvedMethodSig = null;
                node._resolvedMethodClass = null;
            }
            if (structLitIndices.length > 0) {
                this.resolveStructLiteralArgs(args, m.paramTypes, structLitIndices);
            }
            return this.callReturnType(node, m.returnTypes || [m.returnType || 'any']);
        }

        if (callee.kind === 'MemberAccess') {
            const objClass = this.resolveObjectClass(callee.object);
            if (!objClass) {
                if (callee.object.kind === 'ThisExpr') return 'error';
                const objType = this.visitNode(callee.object);
                if (objType !== 'error') {
                    this.pushError(`El tipo '${objType}' no es una clase, no se puede llamar '${callee.property}()'.`, callee);
                }
                return 'error';
            }
            const candidates = this.lookupMethods(objClass.sym, callee.property);
            if (candidates.length === 0) {
                this.pushError(`La clase '${objClass.className}' no tiene un método '${callee.property}()'.`, callee);
                return 'error';
            }
            const resolved = this.resolveOverload(candidates, argTypes, args);
            if (resolved.status === 'not-found') {
                this.pushError(`No hay sobrecarga de '${callee.property}' compatible con (${argTypes.join(', ')}).`, node);
                return 'error';
            }
            if (resolved.status === 'ambiguous') {
                this.pushError(`Llamada a '${callee.property}' ambigua: múltiples sobrecargas compatibles.`, node);
                return 'error';
            }
            const m = resolved.candidate.member;
            if (!this.isAccessible(m, resolved.candidate.owner)) {
                this.pushError(`El método '${callee.property}' de '${resolved.candidate.owner.name}' es '${m.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, callee);
                return 'error';
            }
            const ownedReceiver = this.ownedLocalFromExpr(callee.object);
            const returnTypes = m.returnTypes || [m.returnType || 'any'];
            const returnType = returnTypes[0] || 'any';
            if (ownedReceiver && this.isOwnedReferenceType(returnType)) {
                this.pushError(`No se puede obtener '${returnType}' desde '${ownedReceiver.name}': la referencia podría sobrevivir al propietario.`, node);
                return 'error';
            }
            node._resolvedMethodSig = this.methodSig(callee.property, m.paramCount, m.paramTypes);
            node._resolvedMethodClass = resolved.candidate.owner.name;
            if (structLitIndices.length > 0) {
                this.resolveStructLiteralArgs(args, m.paramTypes, structLitIndices);
            }
            return this.callReturnType(node, returnTypes);
        }

        this.pushError(`Expresión no llamable.`, node);
        return 'error';
    }

    analyzeImportDirective(args, node) {
        if (args.length !== 5) {
            this.pushError(`System.wasi.Import espera 5 argumentos: (module, name, alias, paramTypes[], returnTypes[])`, node);
            return 'void';
        }
        const [modArg, nameArg, aliasArg, paramsArg, returnsArg] = args;
        const isStr = (a) => a.kind === 'StringLiteral';
        const isArr = (a) => a.kind === 'ArrayLiteral';

        if (!isStr(modArg) || !isStr(nameArg) || !isStr(aliasArg)) {
            this.pushError(`System.wasi.Import: los 3 primeros args deben ser strings literales.`, node);
            return 'void';
        }
        if (!isArr(paramsArg) || !isArr(returnsArg)) {
            this.pushError(`System.wasi.Import: los 2 últimos args deben ser array literals.`, node);
            return 'void';
        }
        const alias = aliasArg.value;

        const extract = (arr) => arr.elements
            .filter((e) => e.kind === 'StringLiteral' || e.kind === 'Identifier')
            .map((e) => e.kind === 'StringLiteral' ? e.value : e.name);
        const params = extract(paramsArg);
        const returns = extract(returnsArg);

        if (this.globalScope.lookupCurrent(alias)) {
            this.pushError(`System.wasi.Import: el alias '${alias}' ya está declarado.`, node);
            return 'void';
        }
        this.globalScope.define(alias, {
            kind: 'MethodDecl',
            visibility: 'public',
            returnType: returns[0] || 'void',
            isStatic: true,
            isVirtual: false,
            hasBody: false,
            isVariadic: false,
            paramCount: params.length,
            paramTypes: params,
            isImport: true,
        });
        return 'void';
    }

    analyzeNewExpr(node) {
        const rawName = typeof node.className === 'string'
            ? node.className
            : (node.className.kind === 'QualifiedName' ? node.className.parts.join('::') : String(node.className));

        const resolvedName = this.resolveTypeName(rawName);
        const genericParsed = this.parseGenericType(resolvedName);
        if (genericParsed) {
            this.lookupClassByFullName(resolvedName);
        }

        const parts = resolvedName.split('::');
        let classSym = this.resolveQualified(parts) || this.resolveQualifiedFrom(this.globalScope, parts);
        if (!classSym || classSym.kind !== 'ClassDecl') {
            classSym = this.lookupClassByFullName(resolvedName);
        }

        if (!classSym || classSym.kind !== 'ClassDecl') {
            for (const a of node.args || []) this.visitNode(a);
            this.pushError(`'${rawName}' no es una clase declarada.`, node);
            return 'error';
        }
        if (!this.isTypeAccessible(classSym)) {
            for (const argument of node.args || []) this.visitNode(argument);
            this.pushError(`El tipo '${rawName}' es '${classSym.visibility}' y no es accesible desde este namespace o archivo.`, node);
            return 'error';
        }
        if (classSym.isBuiltin) {
            for (const a of node.args || []) this.visitNode(a);
            this.pushError(`'${rawName}' es un tipo interno del compilador y no puede instanciarse con 'new'.`, node);
            return 'error';
        }
        if (classSym.isInterface) {
            for (const a of node.args || []) this.visitNode(a);
            this.pushError(`No se puede instanciar la interface '${rawName}' con 'new'.`, node);
            return 'error';
        }
        if (classSym.isEffectivelyAbstract) {
            for (const a of node.args || []) this.visitNode(a);
            this.pushError(`No se puede instanciar '${rawName}': la clase es abstracta.`, node);
            return 'error';
        }

        node._resolvedClassName = classSym.name;

        const structLitIndices: number[] = [];
        const argTypes = (node.args || []).map((a, i) => {
            this.rejectOwnedEscape(a, 'pasar al constructor');
            if (a.kind === 'StructLiteral' && !a._targetType) {
                structLitIndices.push(i);
                return 'any';
            }
            return this.visitNode(a);
        });
        if (argTypes.some(t => t === 'error')) return 'error';

        if (argTypes.length === 0) {
            const status = this.defaultCtorStatus(classSym);
            if (status === 'missing') {
                this.pushError(`La clase '${rawName}' no tiene un constructor sin argumentos.`, node);
                return 'error';
            }
            if (status === 'inaccessible') {
                this.pushError(`El constructor por defecto de '${rawName}' no es accesible desde ${this.describeContext()}.`, node);
                return 'error';
            }
            node._resolvedCtorSig = null;
            return classSym.name;
        }

        const candidates = [];
        for (const [, member] of classSym.scope.symbols) {
            if (member.kind === 'ConstructorDecl' && member.paramCount === argTypes.length) {
                candidates.push({ member, owner: classSym });
            }
        }
        const resolved = this.resolveOverload(candidates, argTypes, node.args);
        if (resolved.status !== 'ok') {
            this.pushError(`La clase '${rawName}' no tiene un constructor compatible con (${argTypes.join(', ')})${resolved.status === 'ambiguous' ? ' — llamada ambigua' : ''}.`, node);
            return 'error';
        }
        if (!this.isAccessible(resolved.candidate.member, classSym)) {
            this.pushError(`El constructor de '${rawName}' es '${resolved.candidate.member.visibility}' y no es accesible desde ${this.describeContext()}.`, node);
            return 'error';
        }
        if (structLitIndices.length > 0) {
            this.resolveStructLiteralArgs(node.args, resolved.candidate.member.paramTypes, structLitIndices);
        }
        node._resolvedCtorSig = `__ctor_${argTypes.length}_${resolved.candidate.member.paramTypes.join(',')}`;
        return classSym.name;
    }

    analyzeNewArrayExpr(node) {
        const sizes = node.sizes || [];
        for (const sz of sizes) {
            const szType = this.visitNode(sz);
            if (!INTEGER_TYPES.has(szType) && szType !== 'any') {
                this.pushError(`El tamaño de 'new[]' debe ser entero, se obtuvo '${szType}'.`, sz);
            }
        }

        const rawElem = typeof node.elementType === 'string'
            ? node.elementType
            : String(node.elementType);
        this.validateTypeAccessibility(rawElem, node);

        if (BUILTIN_TYPES_NO_VOID.has(rawElem) || rawElem === 'ptr' || isFnPtrType(rawElem)) {
            node._resolvedElementType = this.resolveTypeName(rawElem);
            return rawElem + '[]'.repeat(sizes.length);
        }

        const resolvedElem = this.resolveTypeName(rawElem);
        if (this.parseGenericType(resolvedElem)) {
            this.lookupClassByFullName(resolvedElem);
        }

        const parts = resolvedElem.split('::');
        let classSym = this.resolveQualified(parts) || this.resolveQualifiedFrom(this.globalScope, parts);
        if (!classSym || classSym.kind !== 'ClassDecl') {
            classSym = this.lookupClassByFullName(resolvedElem);
        }
        if (!classSym || classSym.kind !== 'ClassDecl') {
            this.pushError(`'${rawElem}' no es un tipo válido para 'new[]'.`, node);
            return 'error';
        }

        node._resolvedElementType = classSym.name;
        return classSym.name + '[]'.repeat(sizes.length);
    }

    analyzeIncrementExpr(node) {
        if (!this.checkConstWrite(node.target, node.target)) return 'error';
        const targetType = this.resolveLValueType(node.target);
        if (targetType === 'error') return 'error';
        if (!isNumeric(targetType) && targetType !== 'any') {
            this.pushError(`Operador '${node.op}' requiere un lvalue numérico, se obtuvo '${targetType}'.`, node);
            return 'error';
        }
        return targetType;
    }

    analyzeQualifiedName(node) {
        const topLevelMethods = this.lookupQualifiedTopLevelMethods(node.parts);
        if (topLevelMethods.length > 0) {
            const accessible = topLevelMethods.filter(candidate => this.isTopLevelFunctionAccessible(candidate.member, candidate.owner));
            if (accessible.length === 0) {
                this.pushError(`La función '${node.parts.join('::')}' es '${topLevelMethods[0].member.visibility}' y no es accesible desde ${this.describeContext()}.`, node);
                return 'error';
            }
            if (accessible.length > 1) {
                this.pushError(`La función '${node.parts.join('::')}' está sobrecargada y no puede usarse como valor sin una firma explícita.`, node);
                return 'error';
            }
            const member = accessible[0].member;
            if ((member.returnTypes || []).length > 1) {
                this.pushError(`La función '${node.parts.join('::')}' con resultados múltiples no puede usarse como valor de tipo función.`, node);
                return 'error';
            }
            node._resolvedTopLevelFunction = member.node;
            return `fn(${member.paramTypes.join(',')})->${member.returnType}`;
        }
        const sym = this.resolveQualified(node.parts) ||
                    this.resolveQualifiedFrom(this.globalScope, node.parts);
        if (!sym) {
            this.pushError(`Nombre calificado no encontrado: '${node.parts.join('::')}'.`, node);
            return 'error';
        }
        if (sym.kind === 'NamespaceDecl') {
            this.pushError(`'${node.parts.join('::')}' es un namespace, no un valor.`, node);
            return 'error';
        }
        if (sym.kind === 'EnumDecl') {
            if (!this.isTypeAccessible(sym)) {
                this.pushError(`El tipo '${sym.name}' es '${sym.visibility}' y no es accesible desde este namespace o archivo.`, node);
                return 'error';
            }
            this.pushError(`'${node.parts.join('::')}' es un enum, no un valor (usa Color.RED).`, node);
            return 'error';
        }
        if (sym.kind === 'ClassDecl') {
            if (!this.isTypeAccessible(sym)) {
                this.pushError(`El tipo '${sym.name}' es '${sym.visibility}' y no es accesible desde este namespace o archivo.`, node);
                return 'error';
            }
            return sym.name;
        }
        return sym.type || 'any';
    }

    applyBinaryOp(op, leftType, rightType, node) {
        if (leftType === 'error' || rightType === 'error') return 'error';
        if (leftType === 'any' || rightType === 'any') return 'any';
        if (isFnPtrType(leftType) || isFnPtrType(rightType)) {
            if (op === '==' || op === '!=') return 'bool';
            this.pushError(`Operador '${op}' no aplicable a tipos fn pointer.`, node);
            return 'error';
        }

        if (['<', '>', '<=', '>='].includes(op)) {
            if (!isNumeric(leftType))  this.pushError(`Operador '${op}' requiere operandos numéricos, se obtuvo '${leftType}'.`, node);
            if (!isNumeric(rightType)) this.pushError(`Operador '${op}' requiere operandos numéricos, se obtuvo '${rightType}'.`, node);
            return 'bool';
        }
        if (op === '==' || op === '!=') {
            if (!this.canAssignType(leftType, rightType) && !this.canAssignType(rightType, leftType)) {
                this.pushError(`No se pueden comparar '${leftType}' y '${rightType}' con '${op}'.`, node);
            }
            return 'bool';
        }
        if (op === '&&' || op === '||') {
            if (leftType !== 'bool')  this.pushError(`Operador '${op}' requiere operandos booleanos, se obtuvo '${leftType}'.`, node);
            if (rightType !== 'bool') this.pushError(`Operador '${op}' requiere operandos booleanos, se obtuvo '${rightType}'.`, node);
            return 'bool';
        }
        if (op === '+') {
            if (leftType === 'string' || rightType === 'string') return 'string';
            const r = promoteNumeric(leftType, rightType);
            if (!r) { this.pushError(`Operador '+' no aplicable a '${leftType}' y '${rightType}'.`, node); return 'error'; }
            return r;
        }
        if (['-', '*', '/', '%'].includes(op)) {
            if (op === '-' && leftType === 'ptr' && rightType === 'ptr') return 'int';
            if (op === '%') {
                if (!isIntegerType(leftType))  { this.pushError(`Operador '%' requiere operandos enteros, se obtuvo '${leftType}'.`, node); return 'error'; }
                if (!isIntegerType(rightType)) { this.pushError(`Operador '%' requiere operandos enteros, se obtuvo '${rightType}'.`, node); return 'error'; }
            }
            const r = promoteNumeric(leftType, rightType);
            if (!r) { this.pushError(`Operador '${op}' requiere operandos numéricos, se obtuvo '${leftType}' y '${rightType}'.`, node); return 'error'; }
            return r;
        }
        if (['&', '|', '^', '<<', '>>'].includes(op)) {
            if (!isIntegerType(leftType))  { this.pushError(`Operador '${op}' requiere operandos enteros, se obtuvo '${leftType}'.`, node); return 'error'; }
            if (!isIntegerType(rightType)) { this.pushError(`Operador '${op}' requiere operandos enteros, se obtuvo '${rightType}'.`, node); return 'error'; }
            return promoteNumeric(leftType, rightType);
        }
        return 'any';
    }

    analyzeBinaryOp(node) {
        const leftType = this.visitNode(node.left);
        const rightType = this.visitNode(node.right);
        return this.applyBinaryOp(node.op, leftType, rightType, node);
    }

    analyzeUnaryOp(node) {
        const operandType = this.visitNode(node.operand);
        if (!node.op) return operandType;
        if (node.op === '!') {
            if (operandType !== 'bool' && operandType !== 'any' && operandType !== 'error') {
                this.pushError(`Operador '!' requiere un operando booleano, se obtuvo '${operandType}'.`, node);
                return 'error';
            }
            return 'bool';
        }
        if (node.op === '~') {
            if (!isIntegerType(operandType) && operandType !== 'any' && operandType !== 'error') {
                this.pushError(`Operador '~' requiere un operando entero, se obtuvo '${operandType}'.`, node);
                return 'error';
            }
            return operandType;
        }
        if (node.op === '-' || node.op === '+') {
            if (!isNumeric(operandType) && operandType !== 'any' && operandType !== 'error') {
                this.pushError(`Operador '${node.op}' requiere un operando numérico, se obtuvo '${operandType}'.`, node);
                return 'error';
            }
            if (node.op === '-' && isUnsigned(operandType)) {
                const info = numInfo(operandType);
                return info.bits <= 16 ? 'int' : 'int64';
            }
            return operandType;
        }
        return operandType;
    }

    analyzeTernary(node) {
        const condType = this.visitNode(node.condition);
        if (condType && condType !== 'error' && condType !== 'bool' && condType !== 'any') {
            this.pushError(`La condición del operador '?:' debe ser de tipo 'bool', se obtuvo '${condType}'.`, node.condition);
        }
        const thenType = this.visitNode(node.thenExpr);
        const elseType = this.visitNode(node.elseExpr);
        if (thenType === 'error' || elseType === 'error') return 'error';
        if (thenType === 'any' || elseType === 'any') return 'any';
        if (thenType === elseType) return thenType;
        if (thenType === 'null') return elseType;
        if (elseType === 'null') return thenType;

        const promoted = promoteNumeric(thenType, elseType);
        if (promoted) return promoted;

        if (this.canAssignType(thenType, elseType)) return thenType;
        if (this.canAssignType(elseType, thenType)) return elseType;

        this.pushError(`Las ramas del operador '?:' tienen tipos incompatibles: '${thenType}' y '${elseType}'.`, node);
        return 'error';
    }

    analyzeCastExpr(node) {
        const fromType = this.visitNode(node.expr);
        const toType = node.targetType;
        if (fromType === 'error') return 'error';
        if (isNumeric(fromType) && isNumeric(toType)) {
            // Warning opcional: literal fuera de rango
            if (node.expr.kind === 'NumberLiteral' && node.expr.value !== undefined) {
                const ti = numInfo(toType);
                if (ti && !ti.isFloat) {
                    const raw = node.expr.value;
                    const v = typeof raw === 'bigint' ? raw : BigInt(Math.trunc(raw));
                    let fits = false;
                    if (ti.signed) {
                        const min = -(2n ** BigInt(ti.bits - 1));
                        const max = (2n ** BigInt(ti.bits - 1)) - 1n;
                        fits = v >= min && v <= max;
                    } else {
                        const max = (2n ** BigInt(ti.bits)) - 1n;
                        fits = v >= 0n && v <= max;
                    }
                    if (!fits) {
                        console.warn(`[Warning] [${node.line}:${node.column}] Literal ${raw} no cabe en '${toType}'; se truncará en runtime.`);
                    }
                }
            }
            return toType;
        }
        const reinterp = (t) => t === 'ptr' || t === 'string' || t === 'int';
        if (reinterp(fromType) && reinterp(toType)) return toType;
        this.pushError(`Cast '${fromType} as ${toType}' inválido.`, node);
        return 'error';
    }
// const globalFound = this.lookupGlobalClassMember(name);
    containsThis(node) {
        if (!node || typeof node !== 'object') return false;
        if (Array.isArray(node)) return node.some(c => this.containsThis(c));
        if (node.kind === 'ThisExpr') return true;
        if (node.kind === 'LambdaExpr') return false;
        for (const key of Object.keys(node)) {
            if (key === 'line' || key === 'column' || key === 'kind' || key.startsWith('_')) continue;
            const child = node[key];
            if (child && typeof child === 'object' && this.containsThis(child)) return true;
        }
        return false;
    }

    collectLambdaIdents(node, used, declared) {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
            for (const child of node) this.collectLambdaIdents(child, used, declared);
            return;
        }
        if (node.kind === 'VarDecl') {
            declared.add(node.name);
            if (node.value) this.collectLambdaIdents(node.value, used, declared);
            return;
        }
        if (node.kind === 'Identifier') {
            used.add(node.name);
            return;
        }
        if (node.kind === 'LambdaExpr') return;
        for (const key of Object.keys(node)) {
            if (key === 'line' || key === 'column' || key === 'kind' || key.startsWith('_')) continue;
            const child = node[key];
            if (child && typeof child === 'object') this.collectLambdaIdents(child, used, declared);
        }
    }

    isCapturableType(t) {
        if (!t) return false;
        if (t === 'int' || t === 'int64' || t === 'float' || t === 'double' ||
            t === 'bool' || t === 'char' || t === 'uint8' || t === 'uint16' ||
            t === 'uint32' || t === 'uint64' || t === 'ptr' || t === 'string') return true;
        if (isFnPtrType(t)) return true;
        const sym = this.lookupClassByFullName(this.resolveTypeName(t));
        if (sym && sym.kind === 'EnumDecl') return true;
        if (sym && sym.kind === 'ClassDecl' && !sym.isStruct) return true;
        return false;
    }

    analyzeLambdaExpr(node) {
        const paramTypes = node.params.map(p => p.type || 'any');
        const paramNames = new Set(node.params.map(p => p.name));

        const savedMethod = this.currentMethod;
        const savedScope  = this.currentScope;
        const savedLoop   = this.loopDepth;
        const savedSwitch = this.switchDepth;

        const used = new Set();
        const declared = new Set();
        this.collectLambdaIdents(node.body, used, declared);

        const usesThis = this.containsThis(node.body);
        const captures = [];
        let validThis = false;

        if (usesThis) {
            const thisInScope = this.lookupLocalOnly('this');
            if (thisInScope) {
                captures.push({ name: 'this', type: this.currentClass.name });
                validThis = true;
            } else if (!this.currentClass) {
                this.pushError(`'this' usado en lambda fuera de una clase.`, node);
            } else if (savedMethod && savedMethod.isStatic) {
                this.pushError(`'this' no puede usarse dentro de un método 'static'.`, node);
            } else {
                captures.push({ name: 'this', type: this.currentClass.name });
                validThis = true;
            }
        }

        for (const name of used) {
            if (paramNames.has(name)) continue;
            if (declared.has(name)) continue;

            const local = this.lookupLocalOnly(name);
            if (local) {
                const t = local.type || 'any';
                if (local.isOwned) {
                    this.ensureOwnedAvailable(local, node);
                    this.pushError(`No se puede capturar '${name}' en una lambda: la propiedad 'owned' no puede escapar de su ámbito.`, node);
                    continue;
                }
                if (!this.isCapturableType(t)) {
                    this.pushError(`No se puede capturar '${name}' de tipo '${t}' en lambda (usa primitivos, string, ptr, enum, class o fn).`, node);
                    continue;
                }
                captures.push({ name, type: t });
                continue;
            }

            if (this.currentClass) {
                const found = this.lookupField(this.currentClass.sym, name);
                if (found && !found.member.isStatic && found.member.kind === 'FieldDecl') {
                    const t = found.member.type || 'any';
                    if (!this.isCapturableType(t)) {
                        this.pushError(`No se puede capturar '${name}' de tipo '${t}' en lambda (usa primitivos, string, ptr, enum, class o fn).`, node);
                        continue;
                    }
                    captures.push({ name, type: t });
                    continue;
                }
                if (found) continue;
            }

            const globalFound = this.lookupGlobalClassMember(name);
            if (globalFound) continue;

            const globalSym = this.resolveQualified([name]) || this.resolveQualifiedFrom(this.globalScope, [name]);
            if (globalSym) continue;

            let foundAsFn = false;
            for (const [, clsSym] of this.globalScope.symbols) {
                if (clsSym.kind === 'ClassDecl' && clsSym.scope && !clsSym.isBuiltin) {
                    if (this.lookupMethods(clsSym, name).some(c => c.member.isStatic && c.member.hasBody)) {
                        foundAsFn = true;
                        break;
                    }
                }
            }
            if (foundAsFn) continue;

            this.pushError(`Identificador '${name}' usado en lambda no está declarado.`, node);
        }
        node._captures = captures;

        const lambdaScope = new Scope(this.currentScope, 'method');
        this.currentScope = lambdaScope;
        const tempMethod = {
            name: '<lambda>',
            returnType: 'any',
            isStatic: !validThis,
            _inferredReturn: null,
            _isLambda: true,
        };
        this.currentMethod = tempMethod;
        this.loopDepth = 0;
        this.switchDepth = 0;

        try {
            for (const p of node.params) {
                if (lambdaScope.lookupCurrent(p.name)) {
                    this.pushError(`Parámetro duplicado '${p.name}' en lambda.`, p);
                } else {
                    lambdaScope.define(p.name, { kind: 'Parameter', type: p.type || 'any', isConst: p.isConst || false });
                }
            }
            for (const c of captures) {
                lambdaScope.define(c.name, { kind: 'Capture', type: c.type });
            }
            if (node.body) this.visitNode(node.body);

            const retType = tempMethod._inferredReturn || 'void';
            const fnPtrType = `fn(${paramTypes.join(',')})->${retType}`;
            node._resolvedFnPtrType = fnPtrType;
            return fnPtrType;
        } finally {
            this.currentScope = savedScope;
            this.currentMethod = savedMethod;
            this.loopDepth = savedLoop;
            this.switchDepth = savedSwitch;
        }
    }

    analyzeIdentifierUse(node) {
        let name = node.name;
        name = this.currentUsingAliases().get(name) || name;

        const local = this.lookupLocalOnly(name);
        if (local) {
            if (local.kind === 'ClassDecl') return local.name;
            if (local.isOwned) this.ensureOwnedAvailable(local, node);
            return local.type || 'any';
        }
        if (this.currentClass) {
            const found = this.lookupMember(this.currentClass.sym, name);
            if (found) {
                if (!this.isAccessible(found.member, found.owner)) {
                    this.pushError(`El miembro '${name}' de la clase '${found.owner.name}' es '${found.member.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, node);
                    return 'error';
                }
                if (!this.checkStaticAccess(found.member, name, node)) return 'error';
                if (found.member.kind === 'MethodDecl' && found.member.isStatic && found.member.hasBody) {
                    if ((found.member.returnTypes || []).length > 1) {
                        this.pushError(`La función '${name}' con resultados múltiples no puede usarse como valor de tipo función.`, node);
                        return 'error';
                    }
                    return `fn(${found.member.paramTypes.join(',')})->${found.member.returnType}`;
                }
                return found.member.type || 'any';
            }
        }

        const globalFound = this.lookupGlobalClassMember(name);
        if (globalFound) {
            if (!this.isAccessible(globalFound.member, globalFound.owner)) {
                this.pushError(`El miembro '${name}' de la clase '${globalFound.owner.name}' es '${globalFound.member.visibility || 'private'}' y no es accesible desde ${this.describeContext()}.`, node);
                return 'error';
            }
            if (globalFound.member.kind === 'MethodDecl' && globalFound.member.isStatic && globalFound.member.hasBody) {
                if ((globalFound.member.returnTypes || []).length > 1) {
                    this.pushError(`La función '${name}' con resultados múltiples no puede usarse como valor de tipo función.`, node);
                    return 'error';
                }
                node._resolvedStaticFn = { className: globalFound.owner.name, methodName: name };
                return `fn(${globalFound.member.paramTypes.join(',')})->${globalFound.member.returnType}`;
            }
            node._resolvedStaticField = { className: globalFound.owner.name, fieldName: name };
            return globalFound.member.type || 'any';
        }
// resolveOverload
        let resolvedParts = [name];
        if (!name.includes('::')) {
            for (const ns of this.currentUsingWildcards()) {
                const candidateParts = [ns, name];
                const symCandidate = this.resolveQualified(candidateParts) || this.resolveQualifiedFrom(this.globalScope, candidateParts);
                if (symCandidate) {
                    resolvedParts = candidateParts;
                    break;
                }
            }
        } else {
            resolvedParts = name.split('::');
        }

        const sym = this.resolveQualified(resolvedParts) || this.resolveQualifiedFrom(this.globalScope, resolvedParts);
        if (sym) {
            if (sym.kind === 'ClassDecl' || sym.kind === 'EnumDecl') {
                if (!this.isTypeAccessible(sym)) {
                    this.pushError(`El tipo '${sym.name}' es '${sym.visibility}' y no es accesible desde este namespace o archivo.`, node);
                    return 'error';
                }
                return sym.name;
            }
            if (sym.kind === 'NamespaceDecl') {
                this.pushError(`'${name}' es un namespace, no un valor.`, node);
                return 'error';
            }
            if (sym.kind === 'MethodDecl' && sym.isStatic && sym.hasBody) {
                if ((sym.returnTypes || []).length > 1) {
                    this.pushError(`La función '${name}' con resultados múltiples no puede usarse como valor de tipo función.`, node);
                    return 'error';
                }
                return `fn(${sym.paramTypes.join(',')})->${sym.returnType}`;
            }
            return sym.type || 'any';
        }
        const nameParts = name.split('::');
        const topLevelMethods = nameParts.length > 1
            ? this.lookupQualifiedTopLevelMethods(nameParts)
            : this.lookupTopLevelMethods(name);
        const accessibleTopLevelMethods = topLevelMethods
            .filter(candidate => this.isTopLevelFunctionAccessible(candidate.member, candidate.owner));
        if (accessibleTopLevelMethods.length === 1) {
            const member = accessibleTopLevelMethods[0].member;
            if ((member.returnTypes || []).length > 1) {
                this.pushError(`La función '${name}' con resultados múltiples no puede usarse como valor de tipo función.`, node);
                return 'error';
            }
            node._resolvedTopLevelFunction = member.node;
            return `fn(${member.paramTypes.join(',')})->${member.returnType}`;
        }
        if (accessibleTopLevelMethods.length > 1) {
            this.pushError(`La función '${name}' está sobrecargada y no puede usarse como valor sin una firma explícita.`, node);
            return 'error';
        }
// canAssignType(targetType, sourceType, sourceNode = null) {
        for (const [, clsSym] of this.globalScope.symbols) {
            if (clsSym.kind === 'ClassDecl' && clsSym.scope && !clsSym.isBuiltin) {
                const methods = this.lookupMethods(clsSym, name);
                const m = methods.find(c => c.member.isStatic && c.member.hasBody);
                if (m) {
                    if ((m.member.returnTypes || []).length > 1) {
                        this.pushError(`La función '${name}' con resultados múltiples no puede usarse como valor de tipo función.`, node);
                        return 'error';
                    }
                    return `fn(${m.member.paramTypes.join(',')})->${m.member.returnType}`;
                }
            }
        }

        this.pushError(`Uso de variable o identificador no declarado '${node.name}'.`, node);
        return 'error';
    }
}