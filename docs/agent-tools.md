# AI helper tools (agents)

Syok 3D Studio can offer its editing operations to an AI helper that runs in the same browser. The code is `app/mesh3d-agenttools.js`; the menu item is **Tools ▸ 🤖 AI helper tools (agents)…**.

An AI helper can be anything that talks to the page: a browser with WebMCP (`navigator.modelContext`), a browser extension, or a script on the page that calls `window.SyokMesh3DAgent`.

```js
SyokMesh3DAgent.tools();                    // [{ name, description, inputSchema (JSON Schema), risk: "read" | "change" | "export" }, …]
await SyokMesh3DAgent.call("scene_summary");                 // → { ok: true, tool, result }
await SyokMesh3DAgent.call("op_move", { y: 10, target: { part: "box" } });  // → { ok: true, … } or { ok: false, error, code }
```

## The switch

- **Allow AI helpers to change or export the model** is a checkbox in the panel. It is **off by default**, it is kept **in memory only** (a page reload turns it off, nothing is saved in the browser), and while it is on a banner at the top of the screen says so, with a *Turn off* button.
- With WebMCP, the browser's AI helpers see only the **read** tools until the box is ticked. After it is ticked they also see the **change** and **export** tools; unticking withdraws them again. A tool handle kept from before is refused when it is called (`not_allowed`).
- Scripts on the page that call `window.SyokMesh3DAgent` directly are the page's own code and are not held back by the box. There is no way for them to tick it: only the checkbox in the panel does that.

## Safety rules

1. **Arguments are checked first.** Every call is checked against the tool's JSON Schema before anything runs. An unknown tool, an unknown argument, a missing argument, a wrong type, NaN or Infinity, or data that is not plain JSON is refused with a plain sentence (`code: "bad_args"` or `"unknown_tool"`).
2. **A change is one undo step.** `change` tools use the same path as the studio's buttons (`SyokMesh3DPro._run`, which calls `hist.apply`), so one **Ctrl+Z** reverts the change and **Ctrl+Y** brings back the identical bytes. If the studio refuses (the read-only *Before* view of an AI change, a number that is not allowed, no part with that name, no model open) the answer is `ok: false` with the studio's own reason (`code: "refused"`), and nothing changes. A call is only reported as done when the history grew by exactly one step.
3. **Export never downloads.** `export_model` returns the file as base64 together with its size in bytes and its SHA-256. The studio does not save, download or upload it; the caller decides what to do with the bytes. A file over the size limit is refused: when the triangle and point counts alone show that it cannot fit, it is never made and the answer carries `bytesAtLeast`; otherwise the answer carries its size in `bytes`. A refusal has no SHA-256, because no file is handed over.
4. **No network, no credits, no AI features, no keys.** No tool uses `fetch`, XHR, WebSocket or beacons, spends credits, uses the Tripo or other AI features, reads or writes `localStorage` / `sessionStorage` / IndexedDB, or touches the studio's settings. The tests watch all of these in a real browser, and read the source for them.
5. **Limits.** An answer is at most 2 MB (as base64 / text). A call has a time limit of 20 seconds. Only **one call runs at a time**; another call made meanwhile is refused (`code: "busy"`). Printing checks are limited to 300,000 triangles, and `scene_summary` measures volumes for at most 300,000 triangles in one answer. A page script can make these limits stricter (`SyokMesh3DAgent._limits(…)`) but never looser.
6. **Honest limit of the time limit.** JavaScript cannot interrupt work that is already running in the page. The limit stops *waiting*: a call that is too slow is answered with `code: "timeout"` and its answer is dropped. A *change* that already happened is never reported as failed; it is reported as done with a `warning`.
7. The cutting engine is never started by an agent. While the studio is still loading it, change tools answer `engine_loading`; try again in a few seconds.

## Where the list comes from

The `change` tools are **derived** from the studio's operation registry (`SyokMesh3DCore.OPS`, filled by `registerOp`). Every operation that is not marked `INTERNAL` becomes a tool called `op_<name>`; its arguments, their kinds and which ones are required are read from the operation's own `args`, and its description is the operation's own `doc`. An operation added later by another file shows up here without any change. Operations marked `INTERNAL` (the ones that carry finished geometry from a dialog) and operations with an argument kind the list does not understand are not tools; `list_tools` names them under `skipped` with the reason.

Only these are written by hand: `list_tools`, `scene_summary`, `measure_part`, `check_print` (read) and `export_model` (export, formats `stl`, `obj`, `ply`, `3mf`, `glb`).

The menu items of the other tools (Lithophane, Reduce, Print cost…) open dialogs. An agent cannot drive a dialog, so they are **not** tools; `list_tools` lists them under `ui_only`.

Each answer is `{ ok: true, tool, result }` or `{ ok: false, tool, error, code }`. `target` (on operations that act on a part) is `{ part, half?, region? }`; leave it out to act on every part.

## The tools

The table below is generated from the live tool list and compared with it by `test/feature-agenttools.test.cjs`, so it cannot drift. After a registry change, rewrite it with `M3_UPDATE_DOCS=1 node test/feature-agenttools.test.cjs`.

<!-- tools:begin (generated by SyokMesh3DAgent.docMarkdown; do not edit by hand) -->

| Tool | Risk | What it does | Arguments (* = required) |
| --- | --- | --- | --- |
| `list_tools` | read | List every tool with its risk (read, change or export), the studio menu items that agents cannot drive, and the limits. | none |
| `scene_summary` | read | Summary of the open model: every part with its size in mm, triangle count, colour and whether it is a closed solid, plus the model's overall size and how many u | none |
| `measure_part` | read | Measure one part: size, bounding box, centre, volume, surface area, triangles and whether it is a closed solid. All lengths in mm. | part* |
| `check_print` | read | Run the studio's print check (holes, inside-out faces, thin walls, parts that overlap or float, bed size). Reads the model only. | bed, minWall |
| `export_model` | export | Export the model and RETURN the file as base64 with its size and SHA-256. Nothing is downloaded or saved by the studio; you decide what to do with the bytes. Re | format* |
| `op_scale` | change | Scale the target. factor (all axes) or x/y/z factors. anchor: center\|bottom\|top\|left\|right\|front\|back\|origin Use `target` to pick the part (default: ever | factor, x, y, z, anchor, target |
| `op_resize` | change | Make the target exactly `mm` long along `axis` (x=width, y=height, z=depth). uniform:false scales that axis only. Use `target` to pick the part (default: every  | axis, mm*, uniform, anchor, target |
| `op_stretch` | change | Lengthen (mm > 0) or shorten (mm < 0) the target along `axis` by moving its `end` (max\|min) half; the other end stays. Parts sitting beyond that end ride along | axis*, mm*, end, blend, carry, target |
| `op_move` | change | Move the target by x/y/z millimetres. Use `target` to pick the part (default: every part). Changes the model as one undo step. | x, y, z, target |
| `op_rotate` | change | Rotate the target around `axis` by `degrees` (around its own centre). Use `target` to pick the part (default: every part). Changes the model as one undo step. | axis*, degrees*, target |
| `op_mirror` | change | Mirror the target across the plane perpendicular to `axis`. Use `target` to pick the part (default: every part). Changes the model as one undo step. | axis*, target |
| `op_bend` | change | Bend the target by `degrees` along `along` (its length axis), curving around `axis`. Like Blender's Simple Deform bend. Use `target` to pick the part (default:  | along, axis, degrees*, target |
| `op_taper` | change | Taper along `axis`: cross-section scaled by `start` at the min end to `end` at the max end (e.g. start 1, end 0.5 = narrows towards the top). Use `target` to pi | axis, start, end, target |
| `op_twist` | change | Twist the target by `degrees` along `axis`. Use `target` to pick the part (default: every part). Changes the model as one undo step. | axis, degrees*, target |
| `op_color` | change | Colour the target: hex like #ff0000 or a simple name (red, blue, gold, wood…). Use `target` to pick the part (default: every part). Changes the model as one und | hex*, target |
| `op_material` | change | metal 0..1, rough 0..1, opacity 0..1 (1 = solid). Use `target` to pick the part (default: every part). Changes the model as one undo step. | metal, rough, opacity, target |
| `op_rename_part` | change | Rename the target part to `name`. Use `target` to pick the part (default: every part). Changes the model as one undo step. | name*, target |
| `op_delete_part` | change | Delete the target part(s). Use `target` to pick the part (default: every part). Changes the model as one undo step. | target |
| `op_duplicate_part` | change | Copy the target part as `name`, moved by x/y/z mm. Use `target` to pick the part (default: every part). Changes the model as one undo step. | name, x, y, z, target |
| `op_add_shape` | change | Add a new part: shape box\|cylinder\|sphere\|cone with sizes in mm (box: x y z; cylinder: radius height; cone: radius height; sphere: radius), placed at x/y/z ( | shape*, name, x, y, z, width, height, depth, radius, hex |
| `op_set_size_reference` | change | Calibrate: the WHOLE model's size along `axis` is really `mm` (rescales everything so measurements become exact). Changes the model as one undo step. | axis*, mm* |
| `op_center` | change | Centre the whole model at the origin; floor:true also puts its bottom at y = 0. Changes the model as one undo step. | floor |
| `op_flip_up_axis` | change | The model came in with z up instead of y up (or back): rotate so `up` (y or z) becomes the height axis. Changes the model as one undo step. | up |
| `op_hole` | change | Cut a hole or notch into the target part: shape cylinder\|box\|sphere. cylinder: radius, axis (direction it drills: x\|y\|z, default y), length (default: right  | shape, radius, width, height, depth, axis, length, x, y, z, target |
| `op_boolean` | change | Combine two parts exactly. The target part is changed using the part named in `with`: mode subtract (target minus with), union (join them into one), intersect ( | mode*, with*, keep_tool, target |
| `op_hollow` | change | Make the target part hollow (like a shell) with walls `wall` mm thick, for saving material when 3D printing. drain: radius of a small hole in the bottom to let  | wall*, drain, target |
| `op_round_edges` | change | Round off the sharp outside edges and corners of the target part with radius `radius` mm, like sanding every edge to the same curve (a fillet). mode chamfer cut | radius*, mode, min_angle, target |
| `op_add_model` | change | Add a ready-made shape as a new part: kind rounded_box\|gear\|nut\|bolt\|tube\|torus\|pyramid\|star\|stairs\|text\|thread. Sizes in mm: rounded_box = box with r | kind*, name, x, y, z, width, height, depth, radius, teeth, thickness, bore, length, tube, points, inner, steps, pitch, text, color |
| `op_preset` | change | Give the target a ready-made material: metal, chrome, gold, silver, copper, glass, plastic, rubber, wood, matte, ceramic. Use `target` to pick the part (default | name*, target |
| `op_split_pieces` | change | Split the target part into its separate loose pieces (like a single-mesh file made of several objects), each becoming its own part so it can be selected, colour | min_triangles, target |
| `op_split_plane` | change | Cut the target part into two parts at a flat plane across `axis`, `at` mm from the part's minimum end (or at_fraction 0..1). Triangles go to the side their cent | axis*, at, at_fraction, target |
| `op_pattern` | change | Make repeated copies of the target part (one part). count = how many there are in the end, the original included (2 to 100). mode line (default): in a row along | mode, count*, spacing, axis, angle, x, y, z, join, target |
| `op_sculpt` | change | Brush strokes on the target part. mode push (raise, +strength mm), pull (dent), smooth (strength 0..1), flatten (0..1), inflate. dabs = list of [x, y, z, radius | mode, target |
| `op_animate` | change | Animate the target part: prop move\|rotate\|scale along axis x\|y\|z (scale: axis omitted = all axes) from `from` to `to` (move: mm, rotate: degrees, scale: fac | prop*, axis, to*, from, start, duration, loop, pingpong, ease, trigger, target |
| `op_clear_animation` | change | Remove all animation from the target part. Use `target` to pick the part (default: every part). Changes the model as one undo step. | target |
| `op_layer_remove` | change | Take one picture layer off the target part. layer = color (the colour picture), normal (bump), mr (roughness + metal), emissive (glow), ao (shade in corners). T | layer*, target |
| `op_layer_strength` | change | How strong a picture layer of the target part shows: layer normal (bump), strength 0 to 4 (1 = as made), or layer ao (shade in corners), 0 to 1. Use `target` to | layer*, strength*, target |
| `op_make_printable` | change | Get the whole model ready for a 3D printer in one go: clean (remove empty triangles, join duplicate points), scale down to fit the print bed (bed_x, bed_y, bed_ | bed_x, bed_y, bed_z, min_wall, margin, scale_up, clean, scale, place, thicken |
| `op_mesh_move` | change | Move chosen points of one part by d = [dx, dy, dz] mm. verts = vertex numbers. Used by Edit mode (Tools menu): the numbers are the point / triangle numbers of t | target |
| `op_mesh_extrude` | change | Pull chosen triangles (faces) out along their average direction by dist mm (negative = push in). New side walls keep the solid closed. Used by Edit mode (Tools  | dist*, target |
| `op_mesh_inset` | change | Shrink chosen triangles (faces) inwards by amount mm, leaving a ring of faces around them. Used by Edit mode (Tools menu): the numbers are the point / triangle  | amount*, target |
| `op_mesh_bevel` | change | Chamfer chosen edges (each between two faces) flat, width mm from the edge along each face. edges = [[vertex, vertex], …]. Used by Edit mode (Tools menu): the n | width*, target |
| `op_mesh_delete_faces` | change | Delete chosen triangles (faces) of one part. Used by Edit mode (Tools menu): the numbers are the point / triangle numbers of the part at that moment. Use `targe | target |
| `op_mesh_subdivide` | change | Split chosen triangles (faces) into smaller ones at the middle of their edges (all:true = the whole part). Neighbours are split just enough to leave no cracks.  | all, target |
| `op_rig_auto` | change | Build a skeleton (17 joints) for a standing humanoid character and work out how each point of the mesh follows each bone, so it can be posed with rig_pose. Work | target |
| `op_rig_pose` | change | Pose a rigged character. angles = { jointName: [x, y, z] } in degrees from the rest pose (joints: hips, spine, chest, neck, head, shoulder_L, elbow_L, wrist_L,  | preset, angles, target |
| `op_rig_clear` | change | Remove the skeleton from the target part and put the mesh back to its rest (un-posed) shape. Use `target` to pick the part (default: every part). Changes the mo | target |
| `op_reduce_mesh` | change | Reduce the number of triangles of the target part to about `triangles` (a heavy AI mesh becomes light), keeping its shape. clean (default true): weld points and | triangles*, keepBorder, sharpAngle, clean, target |
| `op_uv_unwrap` | change | Automatic UV unwrap of the target part: cuts it into flat charts packed into one square picture (seams copy vertices). margin = space between charts as a fracti | margin, size, test, target |
| `op_uv_paint` | change | Paint on the unwrapped target part. dabs = list of [u, v, radiusUV, r, g, b, a, softness?, erase?] (all 0..1, at most 2000). fill = colour (whole picture, remov | fill, checker, clear, target |
| `op_motion_add` | change | Give a rigged character (rig_auto first) a ready-made movement; it plays in GLB files and web pages. name = one of: stand, talk, fold-arms, phone, yes, no, lean | name*, spot, speed, loop, target |
| `op_motion_remove` | change | Take a movement off the character again (name as in motion_add; without a name: all of them). Use target all. Use `target` to pick the part (default: every part | name, target |

50 tools: 4 read, 45 change, 1 export.

<!-- tools:end -->
