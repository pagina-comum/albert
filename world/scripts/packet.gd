class_name Packet
extends Node2D
## A unit of work in flight: a glowing diamond that arcs from the sender to the receiver.
## Dispatches fly out gold; results fly back green (ok), red (fail) or violet (rate limited).

var from: Vector2
var to: Vector2
var color: Color = Color(1.0, 0.69, 0.0)
var duration: float = 0.9
var _t: float = 0.0
var _trail: Array[Vector2] = []


func launch(from_: Vector2, to_: Vector2, color_: Color, duration_: float = 0.9) -> void:
	from = from_
	to = to_
	color = color_
	duration = duration_
	position = from_


func _process(delta: float) -> void:
	_t += delta
	var k := clampf(_t / duration, 0.0, 1.0)
	var e := k * k * (3.0 - 2.0 * k)
	var mid := (from + to) / 2.0 + Vector2(0, -minf(160.0, from.distance_to(to) * 0.35))
	var p := from.lerp(mid, e).lerp(mid.lerp(to, e), e)
	_trail.append(p)
	if _trail.size() > 12:
		_trail.pop_front()
	position = p
	queue_redraw()
	if k >= 1.0:
		queue_free()


func _draw() -> void:
	var col := WorldPalette.ink(color)
	for i in _trail.size():
		var a := float(i) / maxf(1.0, _trail.size())
		draw_circle(_trail[i] - position, 2.0 + a * 2.0, Color(col, a * 0.35))
	var s := 6.0
	draw_colored_polygon(PackedVector2Array([Vector2(0, -s), Vector2(s, 0), Vector2(0, s), Vector2(-s, 0)]), col)
	draw_circle(Vector2.ZERO, 11, Color(col, 0.15))
