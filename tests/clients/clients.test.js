// Body Double against the client libraries people really use. Set BODYDOUBLE to the program.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import Redis from "ioredis";
import { createClient } from "redis";
import nodemailer from "nodemailer";
import { S3Client, CreateBucketCommand, PutObjectCommand, GetObjectCommand, CopyObjectCommand, HeadObjectCommand, DeleteObjectsCommand, ListObjectsV2Command, paginateListObjectsV2 } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const PORT = 4300 + (process.pid % 500), MAIL = PORT + 1000, base = `http://localhost:${PORT}`;
const api = (path, method = "GET") => fetch(`${base}/_/worlds${path}`, { method }).then(r => r.json());
const s3 = world => new S3Client({ endpoint: base, region: "us-east-1", forcePathStyle: true, credentials: { accessKeyId: world, secretAccessKey: "any" } });
let server;

before(async () => {
  server = spawn(process.env.BODYDOUBLE || "../../bodydouble", ["--port", PORT, "--mail-port", MAIL]);
  await once(server.stdout, "data");
});
after(() => { assert.equal(server.exitCode, null, "the server is still up"); server.kill(); });

test("ioredis: pipelines, transactions, blocking pops and pub/sub", async () => {
  const r = new Redis(`redis://:io@localhost:${PORT}`), sub = new Redis(`redis://:io@localhost:${PORT}`);
  const got = await r.pipeline().set("a", 1).incrby("a", 4).hset("h", { x: 1, y: 2 }).hgetall("h").exec();
  assert.deepEqual(got.map(x => x[1]), ["OK", 5, 2, { x: "1", y: "2" }]);
  assert.deepEqual(await r.multi().rpush("q", "1", "2").lrange("q", 0, -1).exec(), [[null, 2], [null, ["1", "2"]]]);
  const wait = sub.blpop("jobs", 5);
  await r.rpush("jobs", "go");
  assert.deepEqual(await wait, ["jobs", "go"]);
  await sub.subscribe("news");
  const heard = once(sub, "message");
  assert.equal(await r.publish("news", "hi"), 1);
  assert.deepEqual(await heard, ["news", "hi"]);
  r.disconnect(); sub.disconnect();
});

for (const RESP of [2, 3]) test(`node-redis over RESP${RESP}`, async () => {
  const c = await createClient({ url: `redis://nr${RESP}:x@localhost:${PORT}`, RESP }).connect();
  await c.set("k", "v", { EX: 10 });
  assert.equal(await c.get("k"), "v");
  await c.hSet("h", { a: "1" });
  assert.equal((await c.hGetAll("h")).a, "1");
  await c.zAdd("z", [{ score: 2.5, value: "b" }, { score: 1, value: "a" }]);
  assert.deepEqual((await c.zRangeWithScores("z", 0, -1)).map(x => ({ ...x })), [{ value: "a", score: 1 }, { value: "b", score: 2.5 }]);
  assert.equal(await c.get("missing"), null);
  const keys = []; for await (const page of c.scanIterator({ MATCH: "*" })) keys.push(...[].concat(page));
  assert.deepEqual(keys.sort(), ["h", "k", "z"]);
  c.destroy();
});

test("AWS SDK: objects, metadata, copies, ranges, presigned links", async () => {
  const c = s3("aws"), Bucket = "b", Key = "a folder/ünï+c&de.txt";
  await c.send(new CreateBucketCommand({ Bucket }));
  await c.send(new PutObjectCommand({ Bucket, Key, Body: "hello world", ContentType: "text/plain", Metadata: { owner: "ann" } }));
  const o = await c.send(new GetObjectCommand({ Bucket, Key }));
  assert.equal(await o.Body.transformToString(), "hello world");
  assert.equal(o.Metadata.owner, "ann");
  assert.equal(await (await c.send(new GetObjectCommand({ Bucket, Key, Range: "bytes=6-" }))).Body.transformToString(), "world");
  await c.send(new CopyObjectCommand({ Bucket, Key: "copy", CopySource: encodeURI(`${Bucket}/${Key}`).replace("+", "%2B") }));
  assert.equal((await c.send(new HeadObjectCommand({ Bucket, Key: "copy" }))).ContentLength, 11);
  const link = await getSignedUrl(c, new PutObjectCommand({ Bucket, Key: "up" }));
  assert.equal((await fetch(link, { method: "PUT", body: "x", headers: { origin: "http://app.test" } })).headers.get("access-control-allow-origin"), "*");
  assert.equal(await (await fetch(await getSignedUrl(c, new GetObjectCommand({ Bucket, Key: "up" })))).text(), "x");
  await assert.rejects(c.send(new GetObjectCommand({ Bucket, Key: "none" })), { name: "NoSuchKey" });
  await c.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: [{ Key }, { Key: "up" }] } }));
  assert.deepEqual((await c.send(new ListObjectsV2Command({ Bucket }))).Contents.map(x => x.Key), ["copy"]);
});

test("AWS SDK: multipart uploads and paging", async () => {
  const c = s3("big"), Bucket = "b", body = Buffer.alloc(12_000_000, "abcdefg");
  await c.send(new CreateBucketCommand({ Bucket }));
  await new Upload({ client: c, params: { Bucket, Key: "big", Body: body } }).done();
  const o = await c.send(new GetObjectCommand({ Bucket, Key: "big" }));
  assert.match(o.ETag, /-3"$/);
  assert.ok(body.equals(Buffer.from(await o.Body.transformToByteArray())));
  await Promise.all(Array.from({ length: 25 }, (_, i) => c.send(new PutObjectCommand({ Bucket, Key: `n/${i}`, Body: "x" }))));
  let n = 0; for await (const p of paginateListObjectsV2({ client: c, pageSize: 7 }, { Bucket, Prefix: "n/" })) n += p.Contents.length;
  assert.equal(n, 25);
});

test("nodemailer: a message with HTML and an attachment", async () => {
  const t = nodemailer.createTransport(`smtp://post:x@localhost:${MAIL}`);
  await t.sendMail({ from: "shop@x.io", to: "ann@x.io", subject: "Your order ✓", text: "Thanks", html: "<b>Thanks</b>", attachments: [{ filename: "bill.pdf", content: "1234" }] });
  const [m] = await api("/post/mail");
  assert.deepEqual([m.subject, m.text, m.html, m.to, m.attachments[0].name, m.attachments[0].size], ["Your order ✓", "Thanks", "<b>Thanks</b>", ["ann@x.io"], "bill.pdf", 4]);
});

test("a fork copies everything, and 200 tests can each have one", async () => {
  const r = new Redis(`redis://:seed@localhost:${PORT}`);
  await r.set("user", "ann");
  await s3("seed").send(new CreateBucketCommand({ Bucket: "b" }));
  await fetch(`${base}/_/hook/seed/paid?x=1`, { method: "POST", body: "{}" });
  await Promise.all(Array.from({ length: 200 }, async (_, i) => {
    await api(`/seed/fork?to=t${i}`, "POST");
    const mine = new Redis(`redis://:t${i}@localhost:${PORT}`);
    assert.equal(await mine.get("user"), "ann");
    await mine.set("user", i);
    assert.equal(await mine.get("user"), String(i));
    mine.disconnect();
  }));
  assert.equal(await r.get("user"), "ann");
  const t = await api("/t7");
  assert.equal(t.hooks[0].path, "/paid?x=1");
  assert.equal((await fetch(`${base}/_/worlds/nobody`)).status, 404);
  r.disconnect();
});
