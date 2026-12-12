class_name WorldPalette
extends RefCounted
## Every color the world draws with, for the dark and the light theme. Scripts ask this class
## instead of holding constants, so switching theme is one assignment and a redraw.
##
## Agent colors stay the same hue in both themes; on the light floor they are darkened just
## enough to keep text and outlines readable (WCAG-ish contrast against near-white panels).

static var light: bool = false

const NAMED := {
	"amber": Color("#f5b300"),
	"cyan": Color("#22d3ee"),
	"violet": Color("#b07aff"),
	"green": Color("#2ed67a"),
	"coral": Color("#ff7a59"),
	"rose": Color("#f2589b"),
	"sky": Color("#4c9dff"),
	"lime": Color("#9bd636"),
	"slate": Color("#8094a3"),
	"gold": Color("#e0b84a"),
}


static func floor_color() -> Color:
	return Color(0.95, 0.96, 0.97) if light else Color(0.012, 0.031, 0.051)


static func panel_fill() -> Color:
	return Color(1.0, 1.0, 1.0, 0.92) if light else Color(0.02, 0.04, 0.07, 0.86)


static func bubble_fill() -> Color:
	return Color(1.0, 1.0, 1.0, 0.97) if light else Color(0.04, 0.08, 0.11, 0.94)


static func desk_fill() -> Color:
	return Color(0.99, 0.99, 1.0) if light else Color(0.04, 0.08, 0.11)


static func text() -> Color:
	return Color(0.09, 0.13, 0.17) if light else Color(0.81, 0.91, 0.95)


static func dim() -> Color:
	return Color(0.38, 0.45, 0.52) if light else Color(0.36, 0.48, 0.54)


static func eye() -> Color:
	return Color(0.05, 0.07, 0.1) if light else Color(0.01, 0.03, 0.05)


static func accent() -> Color:
	return ink(Color(0.13, 0.83, 0.93))


static func gold() -> Color:
	return ink(Color(1.0, 0.69, 0.0))


static func violet() -> Color:
	return ink(Color(0.69, 0.48, 1.0))


static func green() -> Color:
	return ink(Color(0.18, 0.84, 0.48))


static func red() -> Color:
	return ink(Color(1.0, 0.36, 0.36))


static func sleep_veil() -> Color:
	return Color(0.85, 0.86, 0.95, 0.6) if light else Color(0.0, 0.0, 0.02, 0.55)


## A color as it should be drawn on the current floor: bright hues go darker on the light theme.
static func ink(c: Color) -> Color:
	if not light:
		return c
	return c.darkened(0.28 if c.get_luminance() > 0.55 else 0.12)


## A look's color: "class" keeps the class color, a palette name or "#rrggbb" replaces it.
static func look_color(spec: String, class_color: Color) -> Color:
	if spec == "" or spec == "class":
		return class_color
	if NAMED.has(spec):
		return NAMED[spec]
	if spec.begins_with("#") and spec.length() == 7:
		return Color(spec)
	return class_color
