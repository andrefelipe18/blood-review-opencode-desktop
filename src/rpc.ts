import { Rpc } from "@opencode/plugin/rpc"

/** Um único método: `op` escolhe a operação, como no motor (`engine/git.blood`). */
export const BloodReview = Rpc.define({
  id: "blood-review",
  methods: {
    git: {
      input: {
        type: "object",
        properties: {
          op: { type: "string" },
          dir: { type: "string" },
          name: { type: "string" },
          body: { type: "string" },
          a: { type: "string" },
          b: { type: "string" },
          paths: { type: "array", items: { type: "string" } },
          flag: { type: "boolean" },
          count: { type: "integer", minimum: 0, maximum: 5000 },
        },
        required: ["op", "dir"],
        additionalProperties: false,
      },
      output: { type: "object", additionalProperties: true },
    },
  },
  events: {},
})
