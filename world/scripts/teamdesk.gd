extends Node2D
## The parts of a team's room you can use, drawn on the HUD's layer over the office:
##
## - the project board on the wall: every lane (backlog, ready, doing, you, blocked, done)
##   with its cards; click a card to see it and plan it (start, park, block, change its role
##   or priority, answer it, steer it, reopen it);
## - the team chat: your messages, the product team's board moves and the agents' own lines,
##   and a box to write to the whole team (a new backlog card for the product team), to one
##   agent (a card in that role), to answer a card that needs you or to steer a running one.
##
## Everything it writes goes through the console's own write endpoints with its write
## header, so a console started without --allow-board-writes stays read-only here too.

signal sent(target_agent: String)

const BOARD := Rect2(16, 128, 420, 474)
const CHAT := Rect2(1180, 596, 404, 292)
## Under the producers' row, so the people at work stay in view while a card is open.
const POPOVER := Rect2(452, 346, 380, 318)
const LANES := [
	["backlog", "BACKLOG", "slate"],
	["ready", "READY", "sky"],
	["in_progress", "DOING", "amber"],
	["needs_you", "YOU", "coral"],
	["blocked", "BLOCKED", "rose"],
	["done", "DONE", "green"],
]
const LANE_LABEL_W := 66.0
const CARDS_PER_LANE := 3
const POLL_SECONDS := 3.0

var world: Node = null
var detail: Dictionary = {}
var customer: String = ""
var project: String = ""
var input: LineEdit = null

## The card open in the popover ({} for none), and the lane pages: lane -> first card shown.
var selected: Dictionary = {}
var _pages: Dictionary = {}
## Who the next message goes to: kind po | team | agent | answer | steer | reopen; role or card.
## The product owner by default: it plans what you write, or asks you first.
var target: Dictionary = {"kind": "po"}
var start_now: bool = false
## For the product owner: reply with a todo of questions and an orientation, not cards.
var ask_first: bool = false
## A card to open when the room's data arrives (--card= or ?card=, a link to one card).
var pending_card: String = ""
var _feed_scroll: int = 0

var _t: float = 0.0
var _poll: float = 0.0
var _loading: bool = false
var _status: String = ""
var _status_ok: bool = true
var _status_until: float = 0.0
## Hit areas drawn this frame: [Rect2, Dictionary action].
var _hits: Array = []
var _hover: Vector2 = Vector2(-1, -1)
## The open card's panel as drawn last frame: it grows with what the card has to say.
var _pop: Rect2 = POPOVER


func _ready() -> void:
	input = LineEdit.new()
	input.position = Vector2(CHAT.position.x + 10, CHAT.end.y - 36)
	input.size = Vector2(CHAT.size.x - 86, 26)
	input.max_length = 1000
	input.clear_button_enabled = true
	input.add_theme_font_size_override("font_size", 12)
	input.text_submitted.connect(func(_t2: String) -> void: send())
	input.visible = false
	add_child(input)
	_restyle_input()


func open(cust: String, proj: String) -> void:
	if cust != customer or proj != project:
		detail = {}
		selected = {}
		_pages = {}
		_feed_scroll = 0
		target = {"kind": "po"}
		start_now = false
		ask_first = false
		if input != null:
			input.text = ""
	customer = cust
	project = proj
	visible = true
	input.visible = true
	_restyle_input()
	refresh()


func close() -> void:
	visible = false
	if input != null:
		input.visible = false
		input.release_focus()
	selected = {}


func typing() -> bool:
	return input != null and input.has_focus()


func refresh() -> void:
	if customer == "" or world == null or _loading:
		return
	_loading = true
	var d: Variant = await world.get("api").get_json("/api/office/%s/%s" % [customer.uri_encode(), project.uri_encode()])
	_loading = false
	if d is Dictionary:
		detail = d
		if pending_card != "":
			selected = card_by_id(pending_card)
			if String(selected.get("column", "")) == "needs_you":
				target = {"kind": "answer", "card": pending_card}
			pending_card = ""
		# an answer aimed at a card that no longer waits for you goes back to the product owner
		if String(target.get("kind", "")) == "answer" and String(card_by_id(String(target.get("card", ""))).get("column", "")) != "needs_you":
			target = {"kind": "po"}
		# keep the open card current: it may have moved since
		if pending_card == "" and not selected.is_empty():
			var again := card_by_id(String(selected.get("id", "")))
			selected = again


func card_by_id(id: String) -> Dictionary:
	var lanes: Dictionary = detail.get("lanes", {})
	for k in lanes:
		for c in lanes[k]:
			if c is Dictionary and String(c.get("id", "")) == id:
				return c
	return {}


func _process(delta: float) -> void:
	_t += delta
	if not visible:
		return
	_poll += delta
	if _poll >= POLL_SECONDS:
		_poll = 0.0
		refresh()
	_hover = get_viewport().get_mouse_position()
	queue_redraw()


# ---------------------------------------------------------------- input

## True when the click was ours (a card, a button, a chip, inside a panel).
func handle_click(pos: Vector2) -> bool:
	if not visible:
		return false
	for h in _hits:
		if (h[0] as Rect2).has_point(pos):
			_act(h[1])
			return true
	if not selected.is_empty() and _pop.has_point(pos):
		return true
	if BOARD.has_point(pos) or CHAT.has_point(pos):
		return true
	if not selected.is_empty():
		selected = {} # a click elsewhere closes the card
	return false


## Mouse wheel over the chat scrolls its history; over the board it pages the lane under it.
func handle_wheel(pos: Vector2, up: bool) -> bool:
	if not visible:
		return false
	if CHAT.has_point(pos):
		_feed_scroll = maxi(0, _feed_scroll + (1 if up else -1))
		return true
	if BOARD.has_point(pos):
		for i in LANES.size():
			if _lane_rect(i).has_point(pos):
				_page(String(LANES[i][0]), -1 if up else 1)
				return true
	return false


func _act(a: Dictionary) -> void:
	match String(a.get("do", "")):
		"card":
			selected = card_by_id(String(a["id"]))
		"close":
			selected = {}
		"page":
			_page(String(a["lane"]), int(a.get("step", 1)))
		"move":
			_move(String(a["id"]), String(a["to"]))
		"role":
			_cycle_role(String(a["id"]), int(a.get("step", 1)))
		"priority":
			_set_priority(String(a["id"]), int(a["value"]))
		"target":
			target = a["target"]
			_feed_scroll = 0
			input.grab_focus()
		"start":
			start_now = not start_now
		"askfirst":
			ask_first = not ask_first
		"finish":
			_answer_card(String(a["id"]), "Go with your suggestions.", true)
		"dismiss":
			_dismiss(String(a["id"]))
		"send":
			send()
		"new":
			target = {"kind": "team"}
			input.grab_focus()


## The first question still open on a todo card, or {}.
func _next_question(c: Dictionary) -> Dictionary:
	for q in c.get("questions", []):
		if (q as Dictionary).get("answer") == null:
			return q
	return {}


func _open_questions(c: Dictionary) -> int:
	var n := 0
	for q in c.get("questions", []):
		if (q as Dictionary).get("answer") == null:
			n += 1
	return n


func _answer_card(id: String, text: String, finish: bool) -> void:
	var res: Array = await world.get("api").post_json("/api/instructions", {"text": text, "customer": customer, "project": project, "action": "answer", "card": id, "finish": finish})
	if int(res[0]) == 200:
		var out: Variant = res[1].get("result", {}) if res[1] is Dictionary else {}
		_say(String((out as Dictionary).get("result", "answers sent")) if out is Dictionary else "answers sent", true)
		selected = {}
		if String(target.get("card", "")) == id:
			target = {"kind": "po"}
		sent.emit("loop-product-owner")
	else:
		_say(_error_of(res), false)
	await refresh()


func _dismiss(id: String) -> void:
	var res: Array = await world.get("api").post_json(_base() + "/cards/%s/dismiss" % id.uri_encode(), {"note": "dismissed in the office"})
	if int(res[0]) == 200:
		_say("%s dismissed" % id, true)
		selected = {}
		if String(target.get("card", "")) == id:
			target = {"kind": "po"}
	else:
		_say(_error_of(res), false)
	await refresh()


func _page(lane: String, step: int) -> void:
	var n: int = (detail.get("lanes", {}).get(lane, []) as Array).size()
	var first := int(_pages.get(lane, 0)) + step * CARDS_PER_LANE
	_pages[lane] = clampi(first, 0, maxi(0, (n - 1) / CARDS_PER_LANE * CARDS_PER_LANE))


# ---------------------------------------------------------------- writes

func _base() -> String:
	return "/api/customers/%s/projects/%s" % [customer.uri_encode(), project.uri_encode()]


func _say(text: String, ok: bool) -> void:
	_status = text
	_status_ok = ok
	_status_until = _t + 6.0


func _error_of(res: Array) -> String:
	var code := int(res[0])
	if code == 0:
		return "the console did not answer"
	if res[1] is Dictionary and (res[1] as Dictionary).has("error"):
		return String(res[1]["error"])
	return "the console said %d" % code


func _move(id: String, to: String) -> void:
	var res: Array = await world.get("api").post_json(_base() + "/cards/%s/move" % id.uri_encode(), {"to": to})
	if int(res[0]) == 200:
		_say("%s moved to %s" % [id, to.replace("_", " ")], true)
	else:
		_say(_error_of(res), false)
	await refresh()


func _cycle_role(id: String, step: int) -> void:
	var roles: Array = detail.get("roles", [])
	if roles.is_empty():
		return
	var cur := String(card_by_id(id).get("role", ""))
	var i := roles.find(cur)
	var next := String(roles[(i + step + roles.size()) % roles.size()]) if i >= 0 else String(roles[0])
	var res: Array = await world.get("api").post_json(_base() + "/cards/%s" % id.uri_encode(), {"role": next})
	if int(res[0]) == 200:
		_say("%s now goes to %s" % [id, next], true)
	else:
		_say(_error_of(res), false)
	await refresh()


func _set_priority(id: String, value: int) -> void:
	var res: Array = await world.get("api").post_json(_base() + "/cards/%s" % id.uri_encode(), {"priority": clampi(value, 1, 5)})
	if int(res[0]) != 200:
		_say(_error_of(res), false)
	await refresh()


## Send what is in the box to the current target. "@role ..." at the start picks that agent.
func send() -> void:
	var text := input.text.strip_edges()
	if text == "":
		input.grab_focus()
		return
	var tgt := target.duplicate()
	var m := RegEx.create_from_string("^@([a-z0-9-]+)\\s+").search(text)
	if m != null:
		var r := m.get_string(1).trim_prefix("loop-")
		if r in ["po", "product-owner"]:
			tgt = {"kind": "po"}
		elif r in ["team", "pm"]:
			tgt = {"kind": "team"}
		else:
			tgt = {"kind": "agent", "role": r}
		text = text.substr(m.get_end()).strip_edges()
		if text == "":
			return
	var api: Node = world.get("api")
	var res: Array = [0, null]
	var to_agent := ""
	var keep_target := false
	match String(tgt.get("kind", "team")):
		"po":
			res = await api.post_json("/api/instructions", {"text": text, "customer": customer, "project": project, "action": "po", "mode": "questions" if ask_first else "auto"})
			to_agent = "loop-product-owner"
			keep_target = true
		"team":
			res = await api.post_json("/api/instructions", {"text": text, "customer": customer, "project": project, "action": "ready" if start_now else "backlog"})
			to_agent = "loop-product-owner"
		"agent":
			var role := String(tgt.get("role", ""))
			var title := text.split("\n")[0]
			if title.length() > 90:
				title = title.left(87) + "..."
			res = await api.post_json(_base() + "/cards", {"title": title, "goal": text, "role": role, "column": "ready" if start_now else "backlog"})
			to_agent = "loop-" + role
		"answer", "steer":
			res = await api.post_json("/api/instructions", {"text": text, "customer": customer, "project": project, "action": String(tgt["kind"]), "card": String(tgt.get("card", ""))})
			var c := card_by_id(String(tgt.get("card", "")))
			to_agent = "loop-" + String(c.get("role", "")) if c.get("role") != null else ""
			if String(c.get("kind", "")) == "questions":
				# one answer per message, to the first open question; stay on the card while
				# questions are left, so the next message answers the next one
				to_agent = "loop-product-owner"
				keep_target = _open_questions(c) > 1
		"reopen":
			res = await api.post_json(_base() + "/cards/%s/move" % String(tgt.get("card", "")).uri_encode(), {"to": "backlog", "note": text})
	var code := int(res[0])
	if code >= 200 and code < 300:
		input.text = ""
		_feed_scroll = 0
		_say(_sent_text(tgt), true)
		# the message shows at once; the next poll brings what the console made of it
		var feed: Array = detail.get("feed", [])
		feed.append({"ts": Time.get_datetime_string_from_system(true), "kind": "you", "who": "you", "text": text, "pending": true})
		detail["feed"] = feed
		if String(tgt.get("kind", "")) in ["answer", "steer", "reopen"] and not keep_target:
			target = {"kind": "po"}
		sent.emit(to_agent)
		refresh()
	else:
		_say(_error_of(res), false)


func _sent_text(tgt: Dictionary) -> String:
	match String(tgt.get("kind", "team")):
		"po":
			return "sent to the product owner; it replies here" + (" with questions for you" if ask_first else "")
		"agent":
			return "a card for %s is on %s" % [String(tgt.get("role", "")), "READY: the dispatcher starts it" if start_now else "the backlog"]
		"answer":
			if String(card_by_id(String(tgt.get("card", ""))).get("kind", "")) == "questions":
				return "answer saved on %s" % String(tgt.get("card", ""))
			return "answer sent to %s; its run picks it up on the next tick" % String(tgt.get("card", ""))
		"steer":
			return "steer queued for %s" % String(tgt.get("card", ""))
		"reopen":
			return "%s is back on the backlog" % String(tgt.get("card", ""))
	return "on the board for the product team" + (" and READY to start" if start_now else "")


# ---------------------------------------------------------------- drawing

func _ink() -> Color:
	return WorldPalette.text()


func _panel(r: Rect2, accent: Color, solid: bool = false) -> void:
	var L := WorldPalette.light
	draw_rect(Rect2(r.position + Vector2(3, 5), r.size), Color(0, 0, 0, 0.10 if L else 0.35))
	var fill := WorldPalette.panel_fill()
	if solid:
		fill.a = 1.0
	draw_rect(r, fill)
	draw_rect(r, Color(accent, 0.35), false, 1.0)
	draw_rect(Rect2(r.position, Vector2(r.size.x, 3)), Color(accent, 0.9))


func _restyle_input() -> void:
	if input == null:
		return
	var L := WorldPalette.light
	var sb := StyleBoxFlat.new()
	sb.bg_color = Color(1, 1, 1) if L else Color(0.03, 0.06, 0.09)
	sb.border_color = Color(WorldPalette.accent(), 0.6)
	sb.set_border_width_all(1)
	sb.set_corner_radius_all(4)
	sb.content_margin_left = 8
	sb.content_margin_right = 8
	var focus := sb.duplicate() as StyleBoxFlat
	focus.border_color = WorldPalette.accent()
	focus.set_border_width_all(2)
	input.add_theme_stylebox_override("normal", sb)
	input.add_theme_stylebox_override("focus", focus)
	input.add_theme_color_override("font_color", WorldPalette.text())
	input.add_theme_color_override("font_placeholder_color", WorldPalette.dim())
	input.add_theme_color_override("caret_color", WorldPalette.accent())


func _draw() -> void:
	_hits.clear()
	if not visible:
		return
	var font := ThemeDB.fallback_font
	_draw_board(font)
	_draw_chat(font)
	if not selected.is_empty():
		_draw_popover(font)


func _lane_rect(i: int) -> Rect2:
	var top := BOARD.position.y + 40.0
	var h := (BOARD.size.y - 48.0) / LANES.size()
	return Rect2(BOARD.position.x + 8, top + i * h, BOARD.size.x - 16, h - 4)


## A board on the wall: one lane per column, cards as notes; the open card is outlined.
func _draw_board(font: Font) -> void:
	var L := WorldPalette.light
	var acc := WorldPalette.accent()
	# the board hangs on the wall: a frame, a tray and two pins
	draw_rect(Rect2(BOARD.position + Vector2(4, 6), BOARD.size), Color(0, 0, 0, 0.12 if L else 0.4))
	draw_rect(BOARD, Color(0.97, 0.97, 0.95) if L else Color(0.07, 0.1, 0.13))
	draw_rect(BOARD, Color(0.62, 0.64, 0.66) if L else Color(0.22, 0.28, 0.33), false, 4.0)
	draw_rect(Rect2(BOARD.position.x + 30, BOARD.end.y - 2, BOARD.size.x - 60, 6), Color(0.55, 0.57, 0.6) if L else Color(0.2, 0.25, 0.3))
	for x in [BOARD.position.x + 18, BOARD.end.x - 18]:
		draw_circle(Vector2(x, BOARD.position.y + 10), 4, WorldPalette.red())
	var room: Dictionary = detail.get("room", {})
	var title := String(room.get("name", project)).to_upper()
	draw_string(font, BOARD.position + Vector2(30, 27), "BOARD", HORIZONTAL_ALIGNMENT_LEFT, -1, 11, Color(acc, 0.9))
	draw_string(font, BOARD.position + Vector2(80, 27), title, HORIZONTAL_ALIGNMENT_LEFT, 220, 13, _ink())
	# + CARD: write the new card in the chat box, to the team or to one agent
	var add := Rect2(BOARD.end.x - 88, BOARD.position.y + 12, 66, 20)
	_button(font, add, "+ CARD", acc, {"do": "new"})
	if detail.is_empty():
		draw_string(font, BOARD.position + Vector2(30, 70), "Loading the board..." if customer != "" else "", HORIZONTAL_ALIGNMENT_LEFT, -1, 12, WorldPalette.dim())
		return
	var lanes: Dictionary = detail.get("lanes", {})
	for i in LANES.size():
		var key: String = LANES[i][0]
		var col: Color = WorldPalette.NAMED[LANES[i][2]]
		var lr := _lane_rect(i)
		var cards: Array = lanes.get(key, [])
		var pulse := key == "needs_you" and not cards.is_empty()
		draw_rect(lr, Color(col, (0.10 + 0.05 * sin(_t * 4.0)) if pulse else (0.06 if L else 0.08)))
		draw_rect(Rect2(lr.position, Vector2(4, lr.size.y)), col)
		draw_string(font, lr.position + Vector2(10, 18), String(LANES[i][1]), HORIZONTAL_ALIGNMENT_LEFT, LANE_LABEL_W - 12, 10, WorldPalette.ink(col))
		draw_string(font, lr.position + Vector2(10, 40), str(cards.size()), HORIZONTAL_ALIGNMENT_LEFT, -1, 18, Color(_ink(), 0.85 if cards.size() > 0 else 0.3))
		var first := int(_pages.get(key, 0))
		if first >= cards.size():
			first = 0
			_pages[key] = 0
		var cw := (lr.size.x - LANE_LABEL_W - 6) / CARDS_PER_LANE - 4
		for j in CARDS_PER_LANE:
			var idx := first + j
			if idx >= cards.size():
				break
			var cr := Rect2(lr.position + Vector2(LANE_LABEL_W + j * (cw + 4), 4), Vector2(cw, lr.size.y - 8))
			_draw_card(font, cr, cards[idx], col)
		# paging arrows when a lane has more than fits
		if cards.size() > CARDS_PER_LANE:
			var more := cards.size() - first - CARDS_PER_LANE
			if first > 0:
				_button(font, Rect2(lr.position + Vector2(10, lr.size.y - 18), Vector2(22, 14)), "<", col, {"do": "page", "lane": key, "step": -1})
			if more > 0:
				_button(font, Rect2(lr.position + Vector2(36, lr.size.y - 18), Vector2(26, 14)), "+%d" % more, col, {"do": "page", "lane": key, "step": 1})


func _draw_card(font: Font, cr: Rect2, c: Dictionary, lane_col: Color) -> void:
	var L := WorldPalette.light
	var id := String(c.get("id", ""))
	var open := String(selected.get("id", "")) == id
	var hover := cr.has_point(_hover)
	var role := String(c.get("role", "")) if c.get("role") != null else ""
	var role_col: Color = world.call("class_color", world.call("_class_of", "loop-" + role, "guest")) if role != "" else WorldPalette.dim()
	var paper := lane_col.lightened(0.78) if L else lane_col.darkened(0.72)
	draw_rect(Rect2(cr.position + Vector2(1, 2), cr.size), Color(0, 0, 0, 0.15))
	draw_rect(cr, paper.lightened(0.06) if hover else paper)
	draw_rect(Rect2(cr.position, Vector2(cr.size.x, 3)), lane_col)
	if open:
		draw_rect(cr.grow(1.5), WorldPalette.accent(), false, 2.0)
	var ink := Color(0.12, 0.15, 0.2) if L else Color(0.88, 0.93, 0.96)
	var pr: Variant = c.get("priority")
	draw_string(font, cr.position + Vector2(5, 14), id, HORIZONTAL_ALIGNMENT_LEFT, cr.size.x - 30, 8, Color(ink, 0.6))
	if pr != null:
		draw_string(font, cr.position + Vector2(cr.size.x - 24, 14), "P%d" % int(pr), HORIZONTAL_ALIGNMENT_RIGHT, 20, 8, WorldPalette.red() if int(pr) <= 1 else Color(ink, 0.6))
	var lines := _wrap(font, String(c.get("title", "")), cr.size.x - 10, 9, 2)
	for k in lines.size():
		draw_string(font, cr.position + Vector2(5, 26 + k * 11), lines[k], HORIZONTAL_ALIGNMENT_LEFT, cr.size.x - 10, 9, ink)
	if String(c.get("kind", "")) == "questions" and cr.size.y > 44:
		# a todo for you from the product owner: its colour, and how many questions are open
		var po_col: Color = world.call("class_color", world.call("_class_of", "loop-product-owner", "guest"))
		var n := _open_questions(c)
		draw_circle(cr.position + Vector2(9, cr.size.y - 7), 4.5, po_col)
		draw_string(font, cr.position + Vector2(6.5, cr.size.y - 4), "?", HORIZONTAL_ALIGNMENT_LEFT, -1, 8, Color.WHITE)
		var label := "for you: %d question%s" % [n, "" if n == 1 else "s"] if n > 0 else "answered"
		draw_string(font, cr.position + Vector2(17, cr.size.y - 4), label, HORIZONTAL_ALIGNMENT_LEFT, cr.size.x - 20, 8, WorldPalette.ink(WorldPalette.gold()) if n > 0 else Color(ink, 0.7))
	elif role != "" and cr.size.y > 44:
		draw_circle(cr.position + Vector2(9, cr.size.y - 7), 3.5, role_col)
		draw_string(font, cr.position + Vector2(16, cr.size.y - 4), role, HORIZONTAL_ALIGNMENT_LEFT, cr.size.x - 20, 8, Color(ink, 0.75))
	_hits.append([cr, {"do": "card", "id": id}])


## The open card: what it is, where it came from, and what you can do with it from here.
func _draw_popover(font: Font) -> void:
	var c := selected
	var col_key := String(c.get("column", ""))
	# measure first, so the panel is as tall as the card needs
	var title_lines := _wrap(font, String(c.get("title", "")), POPOVER.size.x - 28, 14, 2)
	var ask_lines := _wrap(font, "? " + String(c["ask"]), POPOVER.size.x - 28, 11, 3) if c.get("ask") != null else PackedStringArray()
	var goal_lines := _wrap(font, String(c["goal"]), POPOVER.size.x - 28, 11, 5) if c.get("goal") != null else PackedStringArray()
	var hist: Array = c.get("history", [])
	var todo := String(c.get("kind", "")) == "questions"
	var qblock := []
	if todo:
		# a todo for you: the orientation and every question, instead of the goal and history
		ask_lines = PackedStringArray()
		goal_lines = _wrap(font, "Orientation: " + String(c["orientation"]), POPOVER.size.x - 28, 10, 4) if c.get("orientation") != null else PackedStringArray()
		hist = []
		for q in c.get("questions", []):
			var qd: Dictionary = q
			var qt := _wrap(font, "%s. %s" % [String(qd.get("id", "")).trim_prefix("Q"), String(qd.get("q", ""))], POPOVER.size.x - 28, 10, 2)
			var sub := ""
			if qd.get("answer") != null:
				sub = ("went with: " if qd.get("assumed", false) else "you: ") + String(qd["answer"])
			elif qd.get("suggested") != null:
				sub = "suggested: " + String(qd["suggested"])
			qblock.append([qt, sub, qd.get("answer") != null])
	var need := 46.0 + title_lines.size() * 18 + 20 + ask_lines.size() * 15 + goal_lines.size() * 15 + 4 + hist.size() * 13 + 50
	for qb in qblock:
		need += (qb[0] as PackedStringArray).size() * 13 + (13 if String(qb[1]) != "" else 0) + 4
	var r := Rect2(POPOVER.position, Vector2(POPOVER.size.x, clampf(need, 150.0, 400.0)))
	_pop = r
	var lane_col: Color = WorldPalette.NAMED["slate"]
	for l in LANES:
		if l[0] == col_key or (col_key == "review" and l[0] == "in_progress"):
			lane_col = WorldPalette.NAMED[l[2]]
	_panel(r, lane_col, true)
	var ink := _ink()
	var dim := WorldPalette.dim()
	var id := String(c.get("id", ""))
	draw_string(font, r.position + Vector2(14, 24), id, HORIZONTAL_ALIGNMENT_LEFT, -1, 11, dim)
	draw_string(font, r.position + Vector2(70, 24), col_key.replace("_", " ").to_upper(), HORIZONTAL_ALIGNMENT_LEFT, -1, 11, WorldPalette.ink(lane_col))
	_button(font, Rect2(r.end.x - 30, r.position.y + 10, 20, 18), "x", dim, {"do": "close"})
	var y := 46.0
	for line in title_lines:
		draw_string(font, r.position + Vector2(14, y), line, HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 14, ink)
		y += 18
	var meta := []
	if c.get("role") != null:
		meta.append("role " + String(c["role"]))
	if c.get("priority") != null:
		meta.append("P%d" % int(c["priority"]))
	if c.get("by") != null:
		meta.append("last by " + String(c["by"]))
	if (c.get("depends_on", []) as Array).size() > 0:
		meta.append("after " + ", ".join(c["depends_on"]))
	draw_string(font, r.position + Vector2(14, y + 2), "   ".join(meta), HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 10, dim)
	y += 20
	if c.get("ask") != null:
		for line in ask_lines:
			draw_string(font, r.position + Vector2(14, y), line, HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 11, WorldPalette.gold())
			y += 15
	if c.get("goal") != null or todo:
		for line in goal_lines:
			draw_string(font, r.position + Vector2(14, y), line, HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 10 if todo else 11, WorldPalette.ink(WorldPalette.gold()) if todo else Color(ink, 0.85))
			y += 14 if todo else 15
	y += 4
	for qb in qblock:
		if y > r.size.y - 50:
			draw_string(font, r.position + Vector2(14, y), "more on Home or the board", HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 9, dim)
			break
		for line in qb[0]:
			draw_string(font, r.position + Vector2(14, y), line, HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 10, Color(ink, 0.6) if qb[2] else ink)
			y += 13
		if String(qb[1]) != "":
			draw_string(font, r.position + Vector2(26, y), String(qb[1]), HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 40, 9, WorldPalette.green() if qb[2] else dim)
			y += 13
		y += 4
	for h in c.get("history", []):
		if y > r.size.y - 56:
			break
		var hd: Dictionary = h
		var what := "%s > %s" % [String(hd.get("from", "new")) if hd.get("from") != null else "new", String(hd.get("to", ""))]
		if hd.get("from") == hd.get("to") and hd.get("note") != null:
			what = String(hd["note"])
		draw_string(font, r.position + Vector2(14, y), "%s  %s" % [String(hd.get("by", "")), what], HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 28, 9, dim)
		y += 13
	# actions: only what the console allows people to do with a card in this column
	var bx := r.position.x + 14
	var by := r.end.y - 34
	var acts: Array = []
	match col_key:
		"backlog":
			acts = [["START", {"do": "move", "id": id, "to": "ready"}, WorldPalette.green()], ["BLOCK", {"do": "move", "id": id, "to": "blocked"}, WorldPalette.red()]]
		"ready":
			acts = [["PARK", {"do": "move", "id": id, "to": "backlog"}, dim], ["BLOCK", {"do": "move", "id": id, "to": "blocked"}, WorldPalette.red()]]
		"blocked":
			acts = [["UNBLOCK", {"do": "move", "id": id, "to": "backlog"}, dim], ["START", {"do": "move", "id": id, "to": "ready"}, WorldPalette.green()]]
		"needs_you":
			acts = [["ANSWER", {"do": "target", "target": {"kind": "answer", "card": id}}, WorldPalette.gold()]]
			if todo:
				acts.append(["GO WITH SUGGESTIONS", {"do": "finish", "id": id}, WorldPalette.green()])
				acts.append(["DISMISS", {"do": "dismiss", "id": id}, dim])
		"in_progress", "review":
			acts = [["STEER", {"do": "target", "target": {"kind": "steer", "card": id}}, WorldPalette.accent()]]
		"done":
			# a todo for you is finished once answered: nothing to reopen
			acts = [] if todo else [["REOPEN", {"do": "target", "target": {"kind": "reopen", "card": id}}, dim]]
	if col_key in ["backlog", "ready", "blocked"]:
		acts.append(["ROLE >", {"do": "role", "id": id, "step": 1}, WorldPalette.violet()])
		var p := int(c.get("priority")) if c.get("priority") != null else 3
		acts.append(["P%d UP" % maxi(1, p - 1), {"do": "priority", "id": id, "value": p - 1}, dim])
	for a in acts:
		var w := font.get_string_size(String(a[0]), HORIZONTAL_ALIGNMENT_LEFT, -1, 10).x + 22
		_button(font, Rect2(bx, by, w, 22), String(a[0]), a[2], a[1])
		bx += w + 6


func _button(font: Font, r: Rect2, label: String, col: Color, action: Dictionary, on: bool = false) -> void:
	var hover := r.has_point(_hover)
	var c := WorldPalette.ink(col)
	draw_rect(r, Color(c, 0.28 if on else (0.18 if hover else 0.08)))
	draw_rect(r, Color(c, 0.9 if (hover or on) else 0.55), false, 1.0)
	draw_string(font, r.position + Vector2(0, r.size.y / 2.0 + 4), label, HORIZONTAL_ALIGNMENT_CENTER, r.size.x, 10, c)
	_hits.append([r, action])


## The team chat: newest at the bottom, yours on the right; then who it goes to, and the box.
func _draw_chat(font: Font) -> void:
	var r := CHAT
	var acc := WorldPalette.accent()
	_panel(r, acc)
	var dim := WorldPalette.dim()
	draw_string(font, r.position + Vector2(12, 22), "TEAM CHAT", HORIZONTAL_ALIGNMENT_LEFT, -1, 12, acc)
	var room: Dictionary = detail.get("room", {})
	draw_string(font, r.position + Vector2(96, 22), String(room.get("name", project)), HORIZONTAL_ALIGNMENT_LEFT, 180, 11, dim)
	if detail.get("writable") == false:
		draw_string(font, r.position + Vector2(r.size.x - 150, 22), "READ ONLY", HORIZONTAL_ALIGNMENT_RIGHT, 138, 10, WorldPalette.red())
	# history, bottom up
	var area := Rect2(r.position + Vector2(10, 32), Vector2(r.size.x - 20, r.size.y - 112))
	var feed: Array = detail.get("feed", [])
	var y := area.end.y
	var skip := _feed_scroll
	var shown := 0
	for i in range(feed.size() - 1, -1, -1):
		var f: Dictionary = feed[i]
		if skip > 0:
			skip -= 1
			continue
		var mine := String(f.get("kind", "")) == "you"
		var who := String(f.get("who", ""))
		var text := String(f.get("text", ""))
		var lines := _wrap(font, text, area.size.x - 90, 10, 3)
		var h := 15.0 + lines.size() * 13.0
		if y - h < area.position.y:
			break
		y -= h + 4
		var w := 0.0
		for l in lines:
			w = maxf(w, font.get_string_size(l, HORIZONTAL_ALIGNMENT_LEFT, -1, 10).x)
		w = clampf(w + 16, 90, area.size.x - 60)
		var col: Color = acc if mine else _who_color(who)
		var bx := area.end.x - w if mine else area.position.x + 16
		var bubble := Rect2(bx, y, w, h)
		draw_rect(bubble, Color(col, 0.16 if mine else 0.08))
		draw_rect(bubble, Color(col, 0.45), false, 1.0)
		if not mine:
			draw_circle(Vector2(area.position.x + 6, y + 8), 5, col)
		var label := "you" if mine else who.trim_prefix("loop-")
		if f.get("verdict") != null:
			label += "  " + String(f["verdict"])
		if f.get("pending", false):
			label += "  sending"
		elif mine and f.get("status") != null and String(f["status"]) != "applied":
			label += "  " + String(f["status"])
		draw_string(font, bubble.position + Vector2(8, 11), label, HORIZONTAL_ALIGNMENT_LEFT, w - 16, 8, WorldPalette.ink(col))
		for k in lines.size():
			draw_string(font, bubble.position + Vector2(8, 24 + k * 13), lines[k], HORIZONTAL_ALIGNMENT_LEFT, w - 16, 10, Color(_ink(), 0.95))
		shown += 1
	if feed.is_empty():
		draw_string(font, area.position + Vector2(4, 20), "Nothing said in this room yet. Write to the team below.", HORIZONTAL_ALIGNMENT_LEFT, area.size.x - 8, 10, dim)
	if _feed_scroll > 0:
		draw_string(font, Vector2(area.end.x - 120, area.position.y + 8), "scrolled up  (wheel)", HORIZONTAL_ALIGNMENT_RIGHT, 116, 8, dim)
	# targets: the team, each member, and what the board asks of you right now
	var cy := r.end.y - 72
	var cx := r.position.x + 10
	var chips: Array = [["PRODUCT OWNER", {"kind": "po"}], ["CARD", {"kind": "team"}]]
	for m in room.get("team", []):
		var role := String((m as Dictionary).get("role", ""))
		if role != "" and role != "product-owner" and role != "project-manager":
			chips.append(["@" + role, {"kind": "agent", "role": role}])
	var lanes: Dictionary = detail.get("lanes", {})
	for c in lanes.get("needs_you", []):
		chips.insert(1, [("ANSWER %s ?" if String(c.get("kind", "")) == "questions" else "ANSWER %s") % String(c["id"]), {"kind": "answer", "card": String(c["id"])}])
	if String(target.get("kind", "")) in ["steer", "reopen"]:
		chips.insert(1, ["%s %s" % [String(target["kind"]).to_upper(), String(target.get("card", ""))], target])
	for ch in chips:
		var w := font.get_string_size(String(ch[0]), HORIZONTAL_ALIGNMENT_LEFT, -1, 9).x + 14
		if cx + w > r.end.x - 92:
			break
		var t: Dictionary = ch[1]
		var on := String(t.get("kind")) == String(target.get("kind")) and String(t.get("role", "")) == String(target.get("role", "")) and String(t.get("card", "")) == String(target.get("card", ""))
		var col := WorldPalette.gold() if String(t.get("kind")) == "answer" else (acc if String(t.get("kind")) == "team" else _who_color("loop-product-owner" if String(t.get("kind")) == "po" else "loop-" + String(t.get("role", ""))))
		var cr := Rect2(cx, cy, w, 18)
		draw_rect(cr, Color(col, 0.3 if on else 0.06))
		draw_rect(cr, Color(col, 0.9 if on else 0.4), false, 1.0)
		draw_string(font, cr.position + Vector2(7, 13), String(ch[0]), HORIZONTAL_ALIGNMENT_LEFT, -1, 9, WorldPalette.ink(col))
		_hits.append([cr, {"do": "target", "target": t}])
		cx += w + 4
	var kind := String(target.get("kind", "team"))
	# "@role ..." typed at the start wins over the chips, so the hint says where it will land
	var typed := RegEx.create_from_string("^@([a-z0-9-]+)\\s").search(input.text)
	var shown_target := target
	if typed != null:
		var tr := typed.get_string(1).trim_prefix("loop-")
		shown_target = {"kind": "po"} if tr in ["po", "product-owner"] else ({"kind": "team"} if tr in ["team", "pm"] else {"kind": "agent", "role": tr})
	var shown_kind := String(shown_target.get("kind", "team"))
	if shown_kind == "po":
		_button(font, Rect2(r.end.x - 86, cy, 76, 18), "ASK ME FIRST" if ask_first else "PLAN IT", WorldPalette.gold() if ask_first else dim, {"do": "askfirst"}, ask_first)
	elif shown_kind == "team" or shown_kind == "agent":
		_button(font, Rect2(r.end.x - 86, cy, 76, 18), "START NOW" if start_now else "BACKLOG", WorldPalette.green() if start_now else dim, {"do": "start"}, start_now)
	# the box and SEND; the hint line says where the message will land
	var hint := ""
	match String(shown_target.get("kind", "team")):
		"po":
			hint = "To the Product Owner: it replies with a todo of questions for you." if ask_first else "To the Product Owner: it plans the backlog, or asks you first if it must."
		"team":
			hint = "A plain card for the team on %s." % ("READY" if start_now else "the backlog")
		"agent":
			hint = "A card for %s on %s." % [String(shown_target.get("role", "")), "READY" if start_now else "the backlog"]
		"answer":
			var tc := card_by_id(String(target.get("card", "")))
			var nq := _next_question(tc)
			if not nq.is_empty():
				hint = "%s/%d %s%s" % [String(nq.get("id", "")), (tc.get("questions", []) as Array).size(), String(nq.get("q", "")), "  suggested: %s" % String(nq["suggested"]) if nq.get("suggested") != null else ""]
			else:
				hint = "Your answer to %s; a run paused for you resumes." % String(target.get("card", ""))
		"steer":
			hint = "A steer for the run on %s." % String(target.get("card", ""))
		"reopen":
			hint = "Say what is not done yet; %s goes back to the backlog." % String(target.get("card", ""))
	if _status != "" and _t < _status_until:
		hint = _status
	draw_string(font, r.position + Vector2(12, r.end.y - r.position.y - 42), hint, HORIZONTAL_ALIGNMENT_LEFT, r.size.x - 24, 9, (WorldPalette.green() if _status_ok else WorldPalette.red()) if (_status != "" and _t < _status_until) else dim)
	var tq := card_by_id(String(target.get("card", ""))) if kind == "answer" else {}
	if String(tq.get("kind", "")) == "questions":
		input.placeholder_text = "Answer %s, or type: go with your suggestions" % String(_next_question(tq).get("id", "it"))
	else:
		input.placeholder_text = "Message %s   (@role to pick an agent)" % ("the Product Owner" if kind == "po" else ("the team" if kind == "team" else (String(target.get("role", "")) if kind == "agent" else String(target.get("card", "")))))
	_button(font, Rect2(r.end.x - 70, r.end.y - 36, 60, 26), "SEND", acc, {"do": "send"})


func _who_color(who: String) -> Color:
	if who == "you":
		return WorldPalette.accent()
	if who == "dispatcher" or who == "orchestrator" or who == "someone":
		return WorldPalette.dim()
	var name := who
	if who == "product-owner" or who == "project-manager":
		name = "loop-" + who
	return world.call("class_color", world.call("_class_of", name, "guest"))


static func _wrap(font: Font, text: String, width: float, size: int, max_lines: int) -> PackedStringArray:
	var out := PackedStringArray()
	var line := ""
	for word in text.replace("\n", " ").split(" ", false):
		var candidate := word if line == "" else line + " " + word
		if font.get_string_size(candidate, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x > width and line != "":
			out.append(line)
			line = word
			if out.size() >= max_lines:
				line = ""
				out[max_lines - 1] = out[max_lines - 1] + "..."
				break
		else:
			line = candidate
	if line != "" and out.size() < max_lines:
		out.append(line)
	return out
