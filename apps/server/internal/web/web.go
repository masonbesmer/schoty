// Package web embeds the built web app (apps/web → internal/web/dist via `pnpm --filter @schoty/web build`).
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var dist embed.FS

// FS returns the built app; it contains only .gitkeep when the web app was not built.
func FS() fs.FS {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err)
	}
	return sub
}
