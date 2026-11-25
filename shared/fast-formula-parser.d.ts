declare module "fast-formula-parser" {
  const FormulaParser: unknown;
  export default FormulaParser;
}

declare module "fast-formula-parser/formulas/operators.js" {
  const operators: { Infix: { compareOp: (a: unknown, op: string, b: unknown, isArray1: boolean, isArray2: boolean) => boolean } };
  export default operators;
}
