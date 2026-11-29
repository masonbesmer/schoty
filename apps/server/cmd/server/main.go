// Command server is the Atlas HTTP server. Phase 0 entry point serving only the
// contract health endpoint; replaced by the full bootstrap in P1-1.
package main

import (
	"context"
	"log/slog"
	"net/http"
	"os"

	"atlas/internal/api"

	"github.com/go-chi/chi/v5"
)

var version = "dev"

type server struct{ api.StrictServerInterface }

func (server) GetHealth(context.Context, api.GetHealthRequestObject) (api.GetHealthResponseObject, error) {
	return api.GetHealth200JSONResponse{Status: api.Ok, Version: version}, nil
}

func main() {
	r := chi.NewRouter()
	api.HandlerFromMuxWithBaseURL(api.NewStrictHandler(server{}, nil), r, "/api/v1")
	addr := os.Getenv("ATLAS_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	slog.Info("listening", "addr", addr)
	if err := http.ListenAndServe(addr, r); err != nil {
		slog.Error("server stopped", "err", err)
		os.Exit(1)
	}
}
