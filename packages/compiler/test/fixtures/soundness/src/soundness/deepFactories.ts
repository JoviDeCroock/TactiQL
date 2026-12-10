import { startQuery, type Todo } from '../graphql';

// Functions made by functions made by ... : n levels of factories before the function the data is given to.
export const make3 = (a0: number) => (a1: number) => (a2: number) => (todo: Todo) => String(todo.done) + a0;
export const make8 = (a0: number) => (a1: number) => (a2: number) => (a3: number) => (a4: number) => (a5: number) => (a6: number) => (a7: number) => (todo: Todo) => String(todo.done) + a0;
export const make9 = (a0: number) => (a1: number) => (a2: number) => (a3: number) => (a4: number) => (a5: number) => (a6: number) => (a7: number) => (a8: number) => (todo: Todo) => String(todo.done) + a0;
export const make12 = (a0: number) => (a1: number) => (a2: number) => (a3: number) => (a4: number) => (a5: number) => (a6: number) => (a7: number) => (a8: number) => (a9: number) => (a10: number) => (a11: number) => (todo: Todo) => String(todo.done) + a0;
export const make30 = (a0: number) => (a1: number) => (a2: number) => (a3: number) => (a4: number) => (a5: number) => (a6: number) => (a7: number) => (a8: number) => (a9: number) => (a10: number) => (a11: number) => (a12: number) => (a13: number) => (a14: number) => (a15: number) => (a16: number) => (a17: number) => (a18: number) => (a19: number) => (a20: number) => (a21: number) => (a22: number) => (a23: number) => (a24: number) => (a25: number) => (a26: number) => (a27: number) => (a28: number) => (a29: number) => (todo: Todo) => String(todo.done) + a0;
export function Call3() {
  return make3(0)(1)(2)(startQuery().todos({ limit: 1 })[0]!);
}
export function Call8() {
  return make8(0)(1)(2)(3)(4)(5)(6)(7)(startQuery().todos({ limit: 2 })[0]!);
}
export function Call9() {
  return make9(0)(1)(2)(3)(4)(5)(6)(7)(8)(startQuery().todos({ limit: 3 })[0]!);
}
export function Call12() {
  return make12(0)(1)(2)(3)(4)(5)(6)(7)(8)(9)(10)(11)(startQuery().todos({ limit: 4 })[0]!);
}
export function Call30() {
  return make30(0)(1)(2)(3)(4)(5)(6)(7)(8)(9)(10)(11)(12)(13)(14)(15)(16)(17)(18)(19)(20)(21)(22)(23)(24)(25)(26)(27)(28)(29)(startQuery().todos({ limit: 5 })[0]!);
}

// Functions that return what the next one returns: n calls deep before the function made.
function hop8_1() {
  return hop8_2();
}
function hop8_2() {
  return hop8_3();
}
function hop8_3() {
  return hop8_4();
}
function hop8_4() {
  return hop8_5();
}
function hop8_5() {
  return hop8_6();
}
function hop8_6() {
  return hop8_7();
}
function hop8_7() {
  return hop8_8();
}
function hop8_8() {
  return (todo: Todo) => String(todo.done);
}
function hop12_1() {
  return hop12_2();
}
function hop12_2() {
  return hop12_3();
}
function hop12_3() {
  return hop12_4();
}
function hop12_4() {
  return hop12_5();
}
function hop12_5() {
  return hop12_6();
}
function hop12_6() {
  return hop12_7();
}
function hop12_7() {
  return hop12_8();
}
function hop12_8() {
  return hop12_9();
}
function hop12_9() {
  return hop12_10();
}
function hop12_10() {
  return hop12_11();
}
function hop12_11() {
  return hop12_12();
}
function hop12_12() {
  return (todo: Todo) => String(todo.done);
}
export function Hops8() {
  return hop8_1()(startQuery().todos({ limit: 6 })[0]!);
}
export function Hops12() {
  return hop12_1()(startQuery().todos({ limit: 7 })[0]!);
}
