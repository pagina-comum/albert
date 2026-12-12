extends Node2D
## The floor under the office: the followed run's project background, falling back to its
## customer's, then to the default grid. Drawn behind everything (z_index -10) so zones,
## desks and packets keep their contrast on any preset, in either theme.
##
## Presets: grid, office, blueprint, night, garden, dots, plain. A tint recolors the preset's
## base; an image (served by the console from the workspace's backgrounds folder) covers the
## floor, with a veil on top so the office stays readable over a busy photo.

var preset: String = "grid"
var tint: Variant = null # Color or null
var texture: Texture2D = null
var _key: String = ""
var _stars: PackedVector2Array = PackedVector2Array()
var _tufts: PackedVector2Array = PackedVector2Array()


func _ready() -> void:
	z_index = -10
	# Fixed seeds: the night sky and the garden do not reshuffle on every theme switch.
	var rng := RandomNumberGenerator.new()
	rng.seed = 7
	for i in 140:
		_stars.append(Vector2(rng.randf() * 1600.0, rng.randf() * 900.0))
	rng.seed = 11
	for i in 220:
		_tufts.append(Vector2(rng.randf() * 1600.0, rng.randf() * 900.0))


## Applies a background dict from the console ({preset, tint, image}); returns the image name
## the caller should fetch, or "" when the floor has none or already has it.
func apply(bg: Variant) -> String:
	var d: Dictionary = bg if bg is Dictionary else {}
	var p := String(d.get("preset", "grid")) if d.get("preset") != null else "grid"
	var t: Variant = d.get("tint")
	var img := String(d.get("image", "")) if d.get("image") != null else ""
	var key := "%s|%s|%s" % [p, str(t), img]
	if key == _key:
		return ""
	_key = key
	preset = p
	tint = Color(String(t)) if t != null and String(t).begins_with("#") else null
	if img == "":
		texture = null
	queue_redraw()
	return img


func set_image(tex: Texture2D) -> void:
	texture = tex
	queue_redraw()


func _base(dark: Color, light_c: Color) -> Color:
	var b := light_c if WorldPalette.light else dark
	if tint is Color:
		# small on dark: a near-black floor turns muddy fast when pulled toward a warm hue
		b = b.lerp(tint, 0.10 if WorldPalette.light else 0.06)
	return b


func _line_col(a: float) -> Color:
	var c: Color = tint if tint is Color else Color(0.13, 0.83, 0.93)
	if WorldPalette.light:
		c = c.darkened(0.35)
	return Color(c, a)


func _draw() -> void:
	var vp := get_viewport_rect().size
	var full := Rect2(Vector2.ZERO, vp)
	var L := WorldPalette.light
	match preset:
		"office":
			draw_rect(full, _base(Color(0.035, 0.04, 0.05), Color(0.94, 0.93, 0.91)))
			var a := _base(Color(0.05, 0.055, 0.065), Color(0.90, 0.89, 0.86))
			for x in range(0, int(vp.x) + 80, 80):
				for y in range(0, int(vp.y) + 80, 80):
					if (x / 80 + y / 80) % 2 == 0:
						draw_rect(Rect2(x, y, 80, 80), a)
			# a wall band and a rug under the core: reads as a room, not a chart
			draw_rect(Rect2(0, 0, vp.x, 26), _line_col(0.10))
			draw_circle(Vector2(1010, 455), 120, _line_col(0.05))
			draw_arc(Vector2(1010, 455), 120, 0, TAU, 96, _line_col(0.12), 2.0)
		"blueprint":
			draw_rect(full, _base(Color(0.03, 0.09, 0.2), Color(0.87, 0.92, 0.98)))
			var fine := Color(1, 1, 1, 0.05) if not L else Color(0.1, 0.3, 0.6, 0.08)
			var bold := Color(1, 1, 1, 0.12) if not L else Color(0.1, 0.3, 0.6, 0.18)
			for x in range(0, int(vp.x) + 20, 20):
				draw_line(Vector2(x, 0), Vector2(x, vp.y), bold if x % 100 == 0 else fine, 1.0)
			for y in range(0, int(vp.y) + 20, 20):
				draw_line(Vector2(0, y), Vector2(vp.x, y), bold if y % 100 == 0 else fine, 1.0)
		"night":
			draw_rect(full, _base(Color(0.01, 0.015, 0.05), Color(0.86, 0.88, 0.96)))
			for i in _stars.size():
				var s := _stars[i]
				var k := 0.35 + 0.25 * float(i % 4)
				draw_circle(s, 0.8 + float(i % 3) * 0.5, Color(1, 1, 0.9, k * 0.6) if not L else Color(0.3, 0.32, 0.55, k * 0.5))
			draw_circle(Vector2(1460, 140), 34, Color(1, 0.96, 0.8, 0.10) if not L else Color(0.4, 0.4, 0.6, 0.10))
			draw_circle(Vector2(1474, 132), 30, _base(Color(0.01, 0.015, 0.05), Color(0.86, 0.88, 0.96)))
		"garden":
			draw_rect(full, _base(Color(0.02, 0.06, 0.035), Color(0.90, 0.96, 0.89)))
			var g := Color(0.2, 0.6, 0.3, 0.22) if not L else Color(0.2, 0.5, 0.25, 0.25)
			for p in _tufts:
				draw_line(p, p + Vector2(-3, -7), g, 1.5)
				draw_line(p, p + Vector2(0, -9), g, 1.5)
				draw_line(p, p + Vector2(3, -7), g, 1.5)
			# a stone path from YOU to the core
			for i in 9:
				var c := Vector2(240 + i * 62, 640 - i * 22)
				draw_circle(c, 16, Color(0.5, 0.5, 0.45, 0.10) if not L else Color(0.55, 0.5, 0.42, 0.18))
		"dots":
			draw_rect(full, _base(Color(0.012, 0.031, 0.051), Color(0.96, 0.97, 0.98)))
			for x in range(10, int(vp.x), 24):
				for y in range(10, int(vp.y), 24):
					draw_circle(Vector2(x, y), 1.3, _line_col(0.18))
		"plain":
			draw_rect(full, _base(Color(0.012, 0.031, 0.051), Color(0.95, 0.96, 0.97)))
		_:
			draw_rect(full, _base(Color(0.012, 0.031, 0.051), Color(0.95, 0.96, 0.97)))
			for x in range(0, int(vp.x) + 40, 40):
				draw_line(Vector2(x, 0), Vector2(x, vp.y), _line_col(0.04 if not L else 0.07), 1.0)
			for y in range(0, int(vp.y) + 40, 40):
				draw_line(Vector2(0, y), Vector2(vp.x, y), _line_col(0.04 if not L else 0.07), 1.0)
	if texture != null:
		# cover: fill the viewport, crop the overflow, keep the aspect
		var ts := texture.get_size()
		var k2 := maxf(vp.x / ts.x, vp.y / ts.y)
		var size := ts * k2
		draw_texture_rect(texture, Rect2((vp - size) / 2.0, size), false)
		draw_rect(full, Color(1, 1, 1, 0.55) if L else Color(0.0, 0.02, 0.04, 0.45))
