// Test helper for test/feature-fbx.test.cjs: loads an .fbx with ufbx (MIT, ufbx.c / ufbx.h in this folder) and prints what ufbx understood as JSON.
// usage: dump file.fbx [bare]      "bare" leaves the big per-corner lists out (used for the large file)
#include "ufbx.h"
#include <stdio.h>
#include <string.h>

static void str(const char *s) { putchar('"'); for (; *s; s++) { unsigned char c = (unsigned char)*s; if (c == '"' || c == '\\') { putchar('\\'); putchar(c); } else if (c < 32) printf("\\u%04x", c); else putchar(c); } putchar('"'); }
static void v2(ufbx_vec2 v) { printf("%.9g,%.9g", v.x, v.y); }
static void v3(ufbx_vec3 v) { printf("%.9g,%.9g,%.9g", v.x, v.y, v.z); }
static void map(const char *key, const ufbx_material_map *m) { printf("\"%s\":{\"v\":[%.9g,%.9g,%.9g],\"has\":%d,\"tex\":", key, m->value_vec4.x, m->value_vec4.y, m->value_vec4.z, m->has_value); str(m->texture ? m->texture->name.data : ""); printf("},"); }

int main(int argc, char **argv) {
	ufbx_load_opts opts = { 0 }; ufbx_error error; int bare = argc > 2;
	opts.strict = true; // refuse anything ufbx would normally repair
	ufbx_scene *s = ufbx_load_file(argv[1], &opts, &error);
	if (!s) { char buf[2048]; ufbx_format_error(buf, sizeof(buf), &error); fprintf(stderr, "%s\n", buf); return 1; }
	printf("{\"version\":%u,\"ascii\":%d,\"creator\":", s->metadata.version, s->metadata.ascii); str(s->metadata.creator.data);
	printf(",\"warnings\":["); for (size_t i = 0; i < s->metadata.warnings.count; i++) { if (i) putchar(','); str(s->metadata.warnings.data[i].description.data); }
	printf("],\"app\":"); str(s->metadata.original_application.name.data);
	printf(",\"unit\":%.9g,\"fps\":%.9g,\"axes\":[%d,%d,%d],\"unknown\":%zu", s->settings.unit_meters, s->settings.frames_per_second, s->settings.axes.right, s->settings.axes.up, s->settings.axes.front, s->unknowns.count);
	printf(",\"nodes\":["); for (size_t i = 0; i < s->nodes.count; i++) { ufbx_node *n = s->nodes.data[i]; if (i) putchar(','); printf("{\"name\":"); str(n->name.data); printf(",\"bone\":%d,\"mesh\":%d,\"parent\":%d,\"at\":[", n->bone != NULL, n->mesh != NULL, n->parent ? (int)n->parent->typed_id : -1); v3(ufbx_transform_position(&n->node_to_world, ufbx_zero_vec3)); printf("],\"rot\":["); v3(n->local_transform.scale); printf(",%.9g]}", n->local_transform.rotation.w); }
	printf("],\"meshes\":["); for (size_t i = 0; i < s->meshes.count; i++) {
		ufbx_mesh *m = s->meshes.data[i]; if (i) putchar(',');
		printf("{\"name\":"); str(m->instances.count ? m->instances.data[0]->name.data : ""); printf(",\"material\":"); str(m->materials.count ? m->materials.data[0]->name.data : "");
		printf(",\"vertices\":%zu,\"triangles\":%zu,\"bad\":%zu,\"skins\":%zu", m->num_vertices, m->num_triangles, m->num_empty_faces + m->num_point_faces + m->num_line_faces, m->skin_deformers.count);
		if (!bare) {
			printf(",\"pos\":["); for (size_t k = 0; k < m->num_indices; k++) { if (k) putchar(','); v3(ufbx_get_vertex_vec3(&m->vertex_position, k)); }
			printf("],\"normal\":["); for (size_t k = 0; k < m->num_indices && m->vertex_normal.exists; k++) { if (k) putchar(','); v3(ufbx_get_vertex_vec3(&m->vertex_normal, k)); }
			printf("],\"uv\":["); for (size_t k = 0; k < m->num_indices && m->vertex_uv.exists; k++) { if (k) putchar(','); v2(ufbx_get_vertex_vec2(&m->vertex_uv, k)); } printf("]");
		}
		if (m->skin_deformers.count) { ufbx_skin_deformer *d = m->skin_deformers.data[0]; double worst = 0; for (size_t v = 0; v < d->vertices.count; v++) { double sum = 0; for (uint32_t w = 0; w < d->vertices.data[v].num_weights; w++) sum += d->weights.data[d->vertices.data[v].weight_begin + w].weight; if (sum - 1 > worst) worst = sum - 1; if (1 - sum > worst) worst = 1 - sum; } printf(",\"clusters\":%zu,\"maxWeights\":%zu,\"weightError\":%.9g", d->clusters.count, d->max_weights_per_vertex, worst); }
		printf("}");
	}
	printf("],\"materials\":["); for (size_t i = 0; i < s->materials.count; i++) {
		ufbx_material *m = s->materials.data[i]; if (i) putchar(','); printf("{\"name\":"); str(m->name.data); printf(",\"shader\":%d,", m->shader_type);
		map("diffuse", &m->fbx.diffuse_color); map("emission", &m->fbx.emission_color); map("clear", &m->fbx.transparency_factor); map("exponent", &m->fbx.specular_exponent); map("reflection", &m->fbx.reflection_factor); map("bump", &m->fbx.bump_factor); map("normal", &m->fbx.normal_map);
		map("pbrColor", &m->pbr.base_color); map("pbrRough", &m->pbr.roughness); map("pbrNormal", &m->pbr.normal_map); map("pbrEmission", &m->pbr.emission_color);
		printf("\"mayaMetal\":%.9g,\"mayaRough\":%.9g,\"links\":{", ufbx_find_real(&m->props, "Maya|metallic", -1), ufbx_find_real(&m->props, "Maya|roughness", -1));
		for (size_t t = 0; t < m->textures.count; t++) { if (t) putchar(','); str(m->textures.data[t].material_prop.data); putchar(':'); str(m->textures.data[t].texture->relative_filename.data); } printf("}}");
	}
	printf("],\"textures\":["); for (size_t i = 0; i < s->textures.count; i++) { ufbx_texture *t = s->textures.data[i]; if (i) putchar(','); printf("{\"file\":"); str(t->relative_filename.data); printf(",\"uvSet\":"); str(t->uv_set.data); printf(",\"bytes\":\""); for (size_t k = 0; k < t->content.size; k++) printf("%02x", ((const unsigned char*)t->content.data)[k]); printf("\"}"); }
	printf("],\"poses\":["); for (size_t i = 0; i < s->poses.count; i++) { if (i) putchar(','); printf("[%d,%zu]", s->poses.data[i]->is_bind_pose, s->poses.data[i]->bone_poses.count); }
	// every movement, every frame: the surface after ufbx's own skinning (one line of world positions per mesh)
	printf("],\"clips\":["); for (size_t i = 0; i < s->anim_stacks.count; i++) {
		ufbx_anim_stack *a = s->anim_stacks.data[i]; size_t keys = 0; for (size_t c = 0; c < s->anim_curves.count; c++) if (s->anim_curves.data[c]->keyframes.count > keys) keys = s->anim_curves.data[c]->keyframes.count;
		if (i) putchar(',');
		printf("{\"name\":"); str(a->name.data); printf(",\"begin\":%.12g,\"end\":%.12g,\"layers\":%zu,\"frames\":[", a->time_begin, a->time_end, a->layers.count);
		double fps = 0; if (a->layers.count && a->layers.data[0]->anim_values.count) { ufbx_anim_curve *c = a->layers.data[0]->anim_values.data[0]->curves[0]; keys = c->keyframes.count; fps = keys > 1 ? 1.0 / (c->keyframes.data[1].time - c->keyframes.data[0].time) : 1; }
		for (size_t f = 0; f < keys && !bare; f++) {
			ufbx_evaluate_opts eo = { 0 }; eo.evaluate_skinning = true; ufbx_scene *e = ufbx_evaluate_scene(s, a->anim, f / fps, &eo, &error); if (!e) return 2; if (f) putchar(','); putchar('['); int first = 1;
			for (size_t k = 0; k < e->meshes.count; k++) { ufbx_mesh *m = e->meshes.data[k]; if (!m->skin_deformers.count) continue; if (!first) putchar(','); first = 0; putchar('['); for (size_t v = 0; v < m->num_indices; v++) { ufbx_vec3 p = ufbx_get_vertex_vec3(&m->skinned_position, v); if (m->skinned_is_local) p = ufbx_transform_position(&m->instances.data[0]->geometry_to_world, p); if (v) putchar(','); v3(p); } putchar(']'); }
			putchar(']'); ufbx_free_scene(e);
		}
		printf("],\"fps\":%.9g}", fps);
	}
	printf("]}\n"); ufbx_free_scene(s); return 0;
}
