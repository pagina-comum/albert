class_name AlbertApi
extends Node
## Talks to the Albert Console: REST for snapshots, Server-Sent Events for the live stream.
##
## In a browser (the console's WORLD tab) it uses the page's own EventSource through
## JavaScriptBridge, same origin, so no CORS and no extra port. On desktop (running the
## project from the editor) it reads the SSE stream with HTTPClient, because WebSocketPeer is
## not what the console speaks and HTTPRequest cannot stream.
##
## Privacy: the console already strips prompt and response text before anything reaches
## /events, so this world can only ever show summaries, span metadata and opt-in narration.

signal event_received(kind: String, data: Variant)
signal connection_changed(ok: bool)

const KINDS: Array[String] = ["init", "harness", "state", "board", "workspace", "dispatcher"]
const RETRY_SECONDS := 3.0

var base_url: String = "http://127.0.0.1:4400"
var is_web: bool = OS.has_feature("web")
var connected: bool = false

# desktop SSE state
var _http: HTTPClient = null
var _phase: int = 0 # 0 idle, 1 connecting, 2 requesting, 3 streaming
var _retry_at: float = 0.0
var _bytes: PackedByteArray = PackedByteArray()

# web: JavaScript objects must stay referenced or the browser garbage-collects the callbacks
var _js_source = null # JavaScriptObject; untyped so its JS methods resolve at runtime
var _js_callbacks: Array = []


func _ready() -> void:
	if is_web:
		var origin: Variant = JavaScriptBridge.eval("window.location.origin", true)
		if origin is String and (origin as String).begins_with("http"):
			base_url = origin
		_open_web_stream()
	else:
		for arg in OS.get_cmdline_user_args():
			if arg.begins_with("--console="):
				base_url = arg.substr(10).trim_suffix("/")
		_http = HTTPClient.new()


func _process(_delta: float) -> void:
	if not is_web:
		_poll_desktop()


# ---------------------------------------------------------------- REST

## GET a JSON document from the console. Returns null on any failure.
func get_json(path: String) -> Variant:
	var req := HTTPRequest.new()
	req.timeout = 15.0
	add_child(req)
	var err := req.request(base_url + path)
	if err != OK:
		req.queue_free()
		return null
	var res: Array = await req.request_completed
	req.queue_free()
	if int(res[0]) != HTTPRequest.RESULT_SUCCESS or int(res[1]) != 200:
		return null
	var body: PackedByteArray = res[3]
	return JSON.parse_string(body.get_string_from_utf8())


## Raw bytes (background images). Null on any failure: the floor just keeps its preset.
func get_bytes(path: String) -> Variant:
	var req := HTTPRequest.new()
	req.timeout = 20.0
	add_child(req)
	if req.request(base_url + path) != OK:
		req.queue_free()
		return null
	var res: Array = await req.request_completed
	req.queue_free()
	if int(res[0]) != HTTPRequest.RESULT_SUCCESS or int(res[1]) != 200:
		return null
	return res[3]


## POSTs JSON with the console's write header. Returns [status, parsed body or null]; status
## 403 means the console is read-only (started without --allow-board-writes).
func post_json(path: String, payload: Variant) -> Array:
	var req := HTTPRequest.new()
	req.timeout = 15.0
	add_child(req)
	var headers := PackedStringArray(["Content-Type: application/json", "X-Albert-Board: 1"])
	if req.request(base_url + path, headers, HTTPClient.METHOD_POST, JSON.stringify(payload)) != OK:
		req.queue_free()
		return [0, null]
	var res: Array = await req.request_completed
	req.queue_free()
	if int(res[0]) != HTTPRequest.RESULT_SUCCESS:
		return [0, null]
	var body: PackedByteArray = res[3]
	return [int(res[1]), JSON.parse_string(body.get_string_from_utf8())]


# ---------------------------------------------------------------- web stream

func _open_web_stream() -> void:
	_js_source = JavaScriptBridge.create_object("EventSource", "/events")
	if _js_source == null:
		push_warning("EventSource unavailable")
		return
	for kind in KINDS:
		var cb := JavaScriptBridge.create_callback(_on_js_event.bind(kind))
		_js_callbacks.append(cb)
		_js_source.addEventListener(kind, cb)
	var on_open := JavaScriptBridge.create_callback(_on_js_open)
	var on_error := JavaScriptBridge.create_callback(_on_js_error)
	_js_callbacks.append(on_open)
	_js_callbacks.append(on_error)
	_js_source.onopen = on_open
	_js_source.onerror = on_error


func _on_js_event(args: Array, kind: String) -> void:
	if args.is_empty():
		return
	var ev: Variant = args[0]
	if ev == null:
		return
	var data: Variant = ev.data
	if data is String:
		var parsed: Variant = JSON.parse_string(data)
		if parsed != null:
			event_received.emit(kind, parsed)


func _on_js_open(_args: Array) -> void:
	_set_connected(true)


func _on_js_error(_args: Array) -> void:
	# The browser's EventSource reconnects by itself.
	_set_connected(false)


# ---------------------------------------------------------------- desktop stream

func _poll_desktop() -> void:
	var now := Time.get_ticks_msec() / 1000.0
	match _phase:
		0:
			if now < _retry_at:
				return
			var parts := _split_url(base_url)
			var err := _http.connect_to_host(parts[0], parts[1])
			if err != OK:
				_fail()
				return
			_phase = 1
		1:
			_http.poll()
			var st := _http.get_status()
			if st == HTTPClient.STATUS_CONNECTED:
				var err2 := _http.request(HTTPClient.METHOD_GET, "/events", PackedStringArray(["Accept: text/event-stream"]))
				if err2 != OK:
					_fail()
				else:
					_phase = 2
			elif st == HTTPClient.STATUS_CONNECTING or st == HTTPClient.STATUS_RESOLVING:
				pass
			else:
				_fail()
		2, 3:
			_http.poll()
			var st3 := _http.get_status()
			if st3 == HTTPClient.STATUS_BODY:
				if _phase == 2:
					_phase = 3
					_set_connected(true)
				var chunk := _http.read_response_body_chunk()
				if chunk.size() > 0:
					_bytes.append_array(chunk)
					_drain()
			elif st3 == HTTPClient.STATUS_REQUESTING or st3 == HTTPClient.STATUS_CONNECTED:
				pass
			else:
				_fail()


func _fail() -> void:
	if _http != null:
		_http.close()
	_phase = 0
	_bytes = PackedByteArray()
	_retry_at = Time.get_ticks_msec() / 1000.0 + RETRY_SECONDS
	_set_connected(false)


## Split complete SSE blocks (terminated by a blank line) out of the byte buffer. Works on
## bytes, not strings, so a UTF-8 character split across two chunks is never corrupted.
func _drain() -> void:
	while true:
		var end := -1
		for i in range(_bytes.size() - 1):
			if _bytes[i] == 10 and _bytes[i + 1] == 10:
				end = i
				break
		if end < 0:
			return
		var block := _bytes.slice(0, end).get_string_from_utf8()
		_bytes = _bytes.slice(end + 2)
		_parse_block(block)


func _parse_block(block: String) -> void:
	var kind := "message"
	var data := ""
	for raw in block.split("\n"):
		var line := raw.trim_suffix("\r")
		if line.begins_with(":"):
			continue
		if line.begins_with("event:"):
			kind = line.substr(6).strip_edges()
		elif line.begins_with("data:"):
			data += line.substr(5).strip_edges()
	if data == "":
		return
	var parsed: Variant = JSON.parse_string(data)
	if parsed != null:
		event_received.emit(kind, parsed)


func _split_url(url: String) -> Array:
	var rest := url
	var tls := false
	if rest.begins_with("https://"):
		rest = rest.substr(8)
		tls = true
	elif rest.begins_with("http://"):
		rest = rest.substr(7)
	var slash := rest.find("/")
	if slash >= 0:
		rest = rest.substr(0, slash)
	var host := rest
	var port := 443 if tls else 80
	var colon := rest.rfind(":")
	if colon >= 0:
		host = rest.substr(0, colon)
		port = int(rest.substr(colon + 1))
	return [("https://" if tls else "") + host, port]


func _set_connected(ok: bool) -> void:
	if ok == connected:
		return
	connected = ok
	connection_changed.emit(ok)
