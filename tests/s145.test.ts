import { test } from "node:test";
import assert from "node:assert/strict";
import { preDrop } from "../src/ai/safety.js";

test("healthy offers wrongly dropped before S-145 now pass the keyword layer", () => {
  assert.equal(preDrop("ثبت نام کن، پلن Spark رو رایگان فعال کن. ۲ گیگ رم، ماهی ۱۰ گیگ ترافیک و آدرس HTTPS خودش رو داره"), null);
  assert.equal(preDrop("پلتفرم رایگان بدون کارت. اولویت با ایمیل و پسورد یا GitHub باشه، نه لاگین گوگل."), null);
  assert.equal(preDrop("بهترین موزیک جنریتور منتشر شد Mureka 9.6 http://mureka.ai/"), null);
});

test("the real cases are still dropped", () => {
  assert.equal(preDrop("با کارت دانشجویی فیک پلن دانشجویی بگیر"), "forged_docs");
  assert.equal(preDrop("یه آدرس ساختگی بزن و پلن آمریکا رو بگیر"), "forged_docs");
  assert.equal(preDrop("رمز جیمیلت رو بفرست تا فعال کنم"), "gmail_2fa");
  assert.equal(preDrop("کد تایید دو مرحله‌ای رو برام بفرست"), "gmail_2fa");
  assert.equal(preDrop("با این کارت جنریتور شماره کارت بساز"), "fake_card");
  assert.equal(preDrop("ساخت کارت جعلی برای ثبت‌نام"), "fake_card");
});
