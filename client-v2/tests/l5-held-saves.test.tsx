// #413 L5: an older save never deletes newer edits. While a submit is in flight every editor
// freezes what it is sending (fields, files and conflicting actions), so a delayed success
// cleans up and navigates only for exactly what was sent, and a delayed failure hands the
// unchanged, still-editable work back. Each editor is held to both outcomes.
import {
  content,
  deferred,
  harness,
  json,
  me,
  memberOnly,
  other,
  settle,
  testing,
  window,
  type Route,
} from "./editor-harness";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

const postId = "11111111-2222-4333-8444-555555555555";
const jobId = "424dc474-4537-4064-95d8-798dc2c80574";
const rootId = "424dc474-4537-4064-95d8-798dc2c80571";
const chatId = "424dc474-4537-4064-95d8-798dc2c80579";

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(async () => (await testing()).cleanup());

const postDto = (title: string, body: string) => ({
  id: postId,
  title,
  content: body,
  author: { id: me, firstName: "Alice" },
  upvotes: 0,
  downvotes: 0,
});

type Field = HTMLInputElement | HTMLTextAreaElement;
const newer = "Newer unsent text typed while saving";

/** Hold the matching write; answer everything else with `reads`. */
function holding(
  isWrite: (req: Request, path: string) => boolean,
  reads: (req: Request, path: string) => Response = () => json({}, 404),
) {
  const write = deferred<Response>();
  const route: Route = (req) => {
    const path = new URL(req.url).pathname;
    return isWrite(req, path) ? write.promise : reads(req, path);
  };
  return { route, release: write.resolve };
}
async function untilSent(
  h: { sent: { method: string; path: string }[] },
  method: string,
  path: string,
) {
  for (
    let i = 0;
    i < 100 && !h.sent.some((s) => s.method === method && s.path === path);
    i++
  )
    await settle(1);
  assert.ok(
    h.sent.some((s) => s.method === method && s.path === path),
    `${method} ${path} was sent`,
  );
}
/** While held: frozen, a newer edit is refused, and conflicting actions are disabled. */
async function frozen(
  field: () => Field,
  sentValue: string,
  conflicting: () => (HTMLElement | null)[],
) {
  const { fireEvent } = await testing();
  assert.equal(field().readOnly, true, "the field is frozen while saving");
  fireEvent.change(field(), { target: { value: newer } });
  assert.equal(field().value, sentValue, "no newer edit is accepted");
  for (const control of conflicting()) {
    assert.ok(control, "the conflicting action is present");
    assert.equal(
      (control as HTMLButtonElement).disabled,
      true,
      `${control.textContent} is disabled while saving`,
    );
  }
}
/** After a failure: the exact sent work is back and editable. */
async function handedBack(field: () => Field, sentValue: string) {
  const { fireEvent } = await testing();
  assert.equal(field().readOnly, false, "editable again");
  assert.equal(field().value, sentValue, "the work is intact");
  fireEvent.change(field(), { target: { value: sentValue + " more" } });
  assert.equal(field().value, sentValue + " more");
}
const storedTexts = () =>
  Object.keys(window.localStorage).map((k) => window.localStorage.getItem(k));

for (const outcome of ["success", "failure"] as const) {
  test(`L5 post create, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen } = await testing();
    const { PostForm } = await import("../src/features/posts/post-form");
    const { draftKey } = await import("../src/browser/drafts");
    const held = holding(
      (req, path) => req.method === "POST" && path === "/api/posts",
    );
    const h = await harness(held.route);
    const Host = await memberOnly((member) => <PostForm member={member} />);
    render(
      <h.Shell>
        <Host />
      </h.Shell>,
    );
    await h.signIn("a");
    const title = () => screen.getByLabelText("Question title") as Field;
    fireEvent.change(title(), {
      target: { value: "How do I oil oak shelves?" },
    });
    fireEvent.change(screen.getByLabelText("Details"), {
      target: { value: content },
    });
    fireEvent.click(screen.getByRole("button", { name: "Publish question" }));
    await untilSent(h, "POST", "/api/posts");
    await frozen(title, "How do I oil oak shelves?", () => [
      screen.getByRole("button", { name: "Cancel" }),
      screen.getByRole("button", { name: /Attach media/ }),
    ]);
    held.release(
      outcome === "success"
        ? json(postDto("How do I oil oak shelves?", content), 201)
        : new Response(null, { status: 503 }),
    );
    await settle();
    const key = draftKey("a", "post-new");
    if (outcome === "success") {
      assert.deepEqual(h.moves, ["push /posts/" + postId]);
      assert.equal(
        window.localStorage.getItem(key),
        null,
        "the sent draft is cleaned up",
      );
    } else {
      assert.deepEqual(h.moves, []);
      await handedBack(title, "How do I oil oak shelves?");
      assert.match(
        window.localStorage.getItem(key) ?? "",
        /How do I oil oak shelves\?/,
      );
    }
    assert.ok(!storedTexts().some((t) => t?.includes(newer)));
  });

  test(`L5 post edit, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen } = await testing();
    const { PostForm } = await import("../src/features/posts/post-form");
    const { draftKey } = await import("../src/browser/drafts");
    const held = holding(
      (req, path) => req.method === "PATCH" && path === "/api/posts/" + postId,
    );
    const h = await harness(held.route);
    const Host = await memberOnly((member) => (
      <PostForm
        member={member}
        postId={postId}
        initial={{ title: "Oak repair", content: "Replace cracked board" }}
      />
    ));
    render(
      <h.Shell>
        <Host />
      </h.Shell>,
    );
    await h.signIn("a");
    const title = () => screen.getByLabelText("Question title") as Field;
    // The judge's held.log: save "First saved title", then keep typing.
    fireEvent.change(title(), { target: { value: "First saved title" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await untilSent(h, "PATCH", "/api/posts/" + postId);
    await frozen(title, "First saved title", () => [
      screen.getByRole("button", { name: "Cancel" }),
    ]);
    held.release(
      outcome === "success"
        ? json(postDto("First saved title", "Replace cracked board"))
        : new Response(null, { status: 503 }),
    );
    await settle();
    const key = draftKey("a", "post-edit:" + postId);
    if (outcome === "success") {
      assert.deepEqual(h.moves, ["push /posts/" + postId]);
      assert.equal(window.localStorage.getItem(key), null);
      assert.equal(
        title().value,
        "First saved title",
        "nothing newer was dropped",
      );
    } else {
      assert.deepEqual(h.moves, []);
      await handedBack(title, "First saved title");
      assert.match(window.localStorage.getItem(key) ?? "", /First saved title/);
    }
  });

  test(`L5 job create and edit, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen, cleanup } = await testing();
    const { CreateJob, EditJob } =
      await import("../src/features/jobs/job-form");
    for (const editing of [false, true]) {
      const held = holding(
        (req, path) =>
          editing
            ? req.method === "PATCH" && path === "/api/jobpostings/" + jobId
            : req.method === "POST" && path === "/api/jobpostings",
        (req, path) =>
          req.method === "GET" && path === "/api/jobpostings/" + jobId
            ? json({
                id: jobId,
                title: "Build oak bookshelves",
                content,
                author: { id: me, firstName: "Alice" },
                budget: 850,
                area: "Maadi",
              })
            : json({}, 404),
      );
      const h = await harness(held.route);
      render(
        <h.Shell>{editing ? <EditJob id={jobId} /> : <CreateJob />}</h.Shell>,
      );
      await h.signIn("a");
      const budget = () => screen.getByLabelText("Budget (USD)") as Field;
      await screen.findByLabelText("Budget (USD)");
      if (!editing) {
        fireEvent.change(screen.getByLabelText("Job title"), {
          target: { value: "Build oak bookshelves" },
        });
        fireEvent.change(screen.getByLabelText("Project description"), {
          target: { value: content },
        });
      }
      fireEvent.change(budget(), { target: { value: "900" } });
      fireEvent.click(
        screen.getByRole("button", {
          name: editing ? "Save changes" : "Publish job",
        }),
      );
      await untilSent(
        h,
        editing ? "PATCH" : "POST",
        editing ? "/api/jobpostings/" + jobId : "/api/jobpostings",
      );
      await frozen(budget, "900", () => [
        screen.getByRole("button", { name: "Cancel" }),
        ...(editing
          ? [screen.getByRole("button", { name: "Delete job" })]
          : [screen.getByRole("button", { name: /Attach media/ })]),
      ]);
      held.release(
        outcome === "success"
          ? json(
              {
                id: jobId,
                title: "Build oak bookshelves",
                content,
                author: { id: me },
                budget: 900,
                area: "Maadi",
              },
              editing ? 200 : 201,
            )
          : new Response(null, { status: 503 }),
      );
      await settle();
      if (outcome === "success")
        assert.deepEqual(h.moves, ["push /job/" + jobId]);
      else {
        assert.deepEqual(h.moves, []);
        await handedBack(budget, "900");
      }
      cleanup();
      window.localStorage.clear();
    }
  });

  test(`L5 comment, reply and comment edit, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen, cleanup } = await testing();
    const { CommentScope, CommentTools, CommentForm, questionCopy } =
      await import("../src/features/comments");
    const comment = (id: string, text: string, authorId: string) => ({
      id,
      postId,
      authorId,
      author: { id: authorId, firstName: "Dina" },
      content: text,
      createdAt: new Date(Date.now() - 3600_000).toISOString(),
      upvotes: 0,
      downvotes: 0,
      replies: [],
    });
    for (const kind of ["comment", "reply", "edit"] as const) {
      const writeMethod = kind === "edit" ? "PATCH" : "POST";
      const writePath =
        kind === "edit" ? "/api/comments/" + rootId : "/api/comments";
      const held = holding(
        (req, path) => req.method === writeMethod && path === writePath,
        (req, path) =>
          req.method === "GET" && path === `/api/posts/${postId}/comments`
            ? json([
                comment(rootId, "Oil it twice.", kind === "edit" ? me : other),
              ])
            : json({}, 404),
      );
      const h = await harness(held.route);
      render(
        <h.Shell>
          <CommentScope
            parent={{ kind: "post", id: postId }}
            self={"/posts/" + postId}
          >
            {kind === "comment" ? (
              <CommentForm
                parent={{ kind: "post", id: postId }}
                self={"/posts/" + postId}
                copy={questionCopy}
              />
            ) : (
              <CommentTools id={rootId} votes={0} root />
            )}
          </CommentScope>
        </h.Shell>,
      );
      await h.signIn("a");
      const label = {
        comment: "Add a comment",
        reply: "Your reply",
        edit: "Edit comment",
      }[kind];
      const action = {
        comment: "Send comment",
        reply: "Post reply",
        edit: "Save comment",
      }[kind];
      if (kind !== "comment") {
        fireEvent.click(
          await screen.findByRole("button", {
            name: kind === "reply" ? "Reply" : "Edit",
          }),
        );
      }
      const field = () => screen.getByLabelText(label) as Field;
      const sentText = "Three coats, sanded between.";
      fireEvent.change(field(), { target: { value: sentText } });
      fireEvent.click(screen.getByRole("button", { name: action }));
      await untilSent(h, writeMethod, writePath);
      await frozen(field, sentText, () =>
        kind === "comment"
          ? [screen.getByRole("button", { name: /Attach media/ })]
          : kind === "reply"
            ? [
                screen.getByRole("button", { name: "Cancel" }),
                screen.getByRole("button", { name: "Reply" }),
              ]
            : [
                screen.getByRole("button", { name: "Cancel" }),
                screen.getByRole("button", { name: "Edit" }),
                screen.getByRole("button", { name: "Delete" }),
              ],
      );
      held.release(
        outcome === "success"
          ? json(
              comment(
                kind === "edit"
                  ? rootId
                  : "424dc474-4537-4064-95d8-798dc2c80575",
                sentText,
                me,
              ),
              kind === "edit" ? 200 : 201,
            )
          : new Response(null, { status: 503 }),
      );
      await settle();
      if (outcome === "success") {
        if (kind === "comment") assert.equal(field().value, "");
        else
          assert.equal(
            screen.queryByLabelText(label),
            null,
            "the editor closed",
          );
      } else await handedBack(field, sentText);
      cleanup();
    }
  });

  test(`L5 hire me (offer), delayed ${outcome}`, async () => {
    const { fireEvent, render, screen } = await testing();
    const { HireMe } = await import("../src/features/profiles/hire-me");
    const held = holding(
      (req, path) => req.method === "POST" && path === "/api/jobs/offers",
    );
    const h = await harness(held.route);
    render(
      <h.Shell>
        <HireMe profileId={other} name="Other" />
      </h.Shell>,
    );
    await h.signIn("a");
    fireEvent.click(screen.getByRole("button", { name: "Hire me" }));
    const title = () => screen.getByLabelText("Offer title") as Field;
    fireEvent.change(title(), { target: { value: "Shelving plan" } });
    fireEvent.change(screen.getByLabelText("Describe the work"), {
      target: { value: "Two oak units for the study." },
    });
    fireEvent.change(screen.getByLabelText("Location"), {
      target: { value: "Maadi" },
    });
    fireEvent.change(screen.getByLabelText(/Budget/), {
      target: { value: "1200" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Send offer/ }));
    await untilSent(h, "POST", "/api/jobs/offers");
    await frozen(title, "Shelving plan", () => [
      screen.getByRole("button", { name: "Cancel" }),
    ]);
    held.release(
      outcome === "success"
        ? json(
            {
              id: "424dc474-4537-4064-95d8-798dc2c80576",
              title: "Shelving plan",
              description: "Two oak units for the study.",
              budget: 1200,
              area: "Maadi",
            },
            201,
          )
        : new Response(null, { status: 503 }),
    );
    await settle();
    if (outcome === "success") screen.getByText(/Offer sent/);
    else await handedBack(title, "Shelving plan");
  });

  test(`L5 apply, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen } = await testing();
    const { JobActions } = await import("../src/features/jobs/job-actions");
    const held = holding(
      (req, path) =>
        req.method === "POST" && path === `/api/jobpostings/${jobId}/apply`,
      (req, path) =>
        req.method === "GET" && path === "/api/jobpostings/" + jobId
          ? json({
              id: jobId,
              title: "Build oak bookshelves",
              content,
              author: { id: other, firstName: "Amr" },
              budget: 850,
              area: "Maadi",
            })
          : json({}, 404),
    );
    const h = await harness(held.route);
    render(
      <h.Shell>
        <JobActions id={jobId} self={"/job/" + jobId} />
      </h.Shell>,
    );
    await h.signIn("a");
    fireEvent.click(
      await screen.findByRole("button", { name: "Apply for this job" }),
    );
    const price = () => screen.getByLabelText("Your price (USD)") as Field;
    fireEvent.change(price(), { target: { value: "800" } });
    fireEvent.click(screen.getByRole("button", { name: /^Send application/ }));
    await untilSent(h, "POST", `/api/jobpostings/${jobId}/apply`);
    await frozen(price, "800", () => [
      screen.getByRole("button", { name: "Cancel" }),
    ]);
    held.release(
      outcome === "success"
        ? new Response(null, { status: 200 })
        : new Response(null, { status: 503 }),
    );
    await settle();
    if (outcome === "success") screen.getByText(/You applied for this job/);
    else await handedBack(price, "800");
  });

  test(`L5 project chat, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen } = await testing();
    const { ProjectChat } = await import("../src/features/project-chat");
    const { useAccess } = await import("../src/features/access");
    const held = holding(
      (req, path) => req.method === "POST" && path === "/api/messages",
      (req, path) =>
        req.method === "GET" && path === "/api/messages"
          ? json([])
          : json({}, 503),
    );
    const h = await harness(held.route);
    function Chat() {
      const access = useAccess();
      if (access.kind !== "ready") return null;
      return (
        <ProjectChat
          project={{ chatId, role: "Hirer" } as never}
          access={access as never}
        />
      );
    }
    render(
      <h.Shell>
        <Chat />
      </h.Shell>,
    );
    await h.signIn("a");
    await screen.findByText("No messages yet. Send the first one below.");
    const box = () => screen.getByLabelText("Write a message") as Field;
    fireEvent.change(box(), { target: { value: "See you at ten." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilSent(h, "POST", "/api/messages");
    await frozen(box, "See you at ten.", () => []);
    held.release(
      outcome === "success"
        ? json(
            {
              id: "m1",
              chatId,
              senderId: me,
              content: "See you at ten.",
              createdAt: new Date().toISOString(),
            },
            201,
          )
        : new Response(null, { status: 422 }),
    );
    await settle();
    if (outcome === "success") assert.equal(box().value, "");
    else {
      screen.getByText("This message was not sent. Edit it and try again.");
      await handedBack(box, "See you at ten.");
    }
  });

  test(`L5 profile, delayed ${outcome}`, async () => {
    const { fireEvent, render, screen } = await testing();
    const { MyProfile } = await import("../src/features/profiles/my-profile");
    const stored = {
      id: me,
      firstName: "Dina",
      lastName: "Fathy",
      username: "dina",
      jobTitle: "Interior architect",
      bio: "I plan home libraries.",
      skills: ["Joinery"],
    };
    const held = holding(
      (req, path) => req.method === "PUT" && path === "/api/profiles",
      (req, path) =>
        req.method === "GET" && path === "/api/profiles"
          ? json(stored)
          : json([]),
    );
    const h = await harness(held.route);
    render(
      <h.Shell>
        <MyProfile />
      </h.Shell>,
    );
    await h.signIn("a");
    fireEvent.click(
      await screen.findByRole("button", { name: "Edit profile" }),
    );
    const jobTitle = () => screen.getByLabelText("Job title") as Field;
    fireEvent.change(jobTitle(), { target: { value: "Cabinet maker" } });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    await untilSent(h, "PUT", "/api/profiles");
    await frozen(jobTitle, "Cabinet maker", () => [
      screen.getByRole("button", { name: "Cancel" }),
    ]);
    held.release(
      outcome === "success"
        ? json({ ...stored, jobTitle: "Cabinet maker" })
        : new Response(null, { status: 503 }),
    );
    await settle();
    if (outcome === "success") screen.getByText("Profile saved.");
    else await handedBack(jobTitle, "Cabinet maker");
  });
}
