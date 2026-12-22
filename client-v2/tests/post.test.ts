import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
const id = "424dc474-4537-4064-95d8-798dc2c80575";
const author = {
  firstName: "Dina",
  lastName: "Fathy",
  id: "SECRET",
  email: "SECRET",
  phoneNumber: "SECRET",
};
const post = {
  id,
  title: "Repair an oak table",
  content: "What finish works?",
  author,
  isUpvoted: true,
  medias: [{ url: "SECRET" }],
  upvotes: 5,
  downvotes: 1,
};
test("guest projection returns only public text; binds replies to this post and drops embedded DTOs", async () => {
  assert.ok(
    existsSync("src/contracts/discussion.ts"),
    "missing guest projection",
  );
  const { projectPost, projectComments } =
    await import("../src/contracts/discussion");
  // Public identity is a display name, a GUID-shaped profile link and a handle only.
  const anonymous = {
    name: "Dina Fathy",
    profileId: null,
    handle: null,
    jobTitle: "",
  };
  assert.deepEqual(projectPost(id, post), {
    title: post.title,
    content: post.content,
    by: "Dina Fathy",
    author: anonymous,
    createdAt: null,
    editedAt: null,
    votes: 4,
    tags: [],
  });
  assert.doesNotMatch(JSON.stringify(projectPost(id, post)), /SECRET/);
  const reply = {
    content: "Try oil.",
    postId: id,
    author,
    id: "SECRET",
    replies: [],
  };
  assert.deepEqual(
    projectComments(id, [
      { ...reply, content: "How about wax?", replies: [reply] },
    ]),
    [
      {
        id: null,
        by: "Dina Fathy",
        author: anonymous,
        createdAt: null,
        editedAt: null,
        content: "How about wax?",
        votes: 0,
        replies: [
          {
            id: null,
            by: "Dina Fathy",
            author: anonymous,
            createdAt: null,
            editedAt: null,
            content: "Try oil.",
            votes: 0,
          },
        ],
      },
    ],
  );
  // Entity-shaped comment ids are public URL anchors (#comment-<id>); anything else is dropped.
  const anchored = projectComments(id, [{ ...reply, id }]);
  assert.equal(anchored[0].id, id);
  assert.throws(() => projectComments(id, [{ ...reply, postId: "other" }]));
  assert.throws(() => projectPost(id, { ...post, id: "other" }));
  assert.throws(() => projectPost(id, { ...post, title: null }));
});
