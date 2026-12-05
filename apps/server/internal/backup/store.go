package backup

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
)

// Store is where archives are published. Put must be atomic: a reader never sees a
// partial archive under its final name.
type Store interface {
	Put(ctx context.Context, name string, write func(io.Writer) error) error
	Open(ctx context.Context, name string) (io.ReadCloser, error)
	List(ctx context.Context) ([]string, error)
	Delete(ctx context.Context, name string) error
}

const nameLayout = "20060102T150405Z"

var archiveName = regexp.MustCompile(`^schoty-backup-(\d{8}T\d{6}Z)\.tar\.gz(\.age)?$`)

// ArchiveName is the published name for an archive taken at t.
func ArchiveName(t time.Time, encrypted bool) string {
	n := "schoty-backup-" + t.UTC().Format(nameLayout) + ".tar.gz"
	if encrypted {
		n += ".age"
	}
	return n
}

// ArchiveTime is the time encoded in a published archive name.
func ArchiveTime(name string) (time.Time, bool) {
	m := archiveName.FindStringSubmatch(name)
	if m == nil {
		return time.Time{}, false
	}
	t, err := time.Parse(nameLayout, m[1])
	return t, err == nil
}

// StoreConfig selects a local directory or an S3-compatible bucket.
type StoreConfig struct {
	Target        string // directory path, or s3://bucket/optional/prefix
	S3Endpoint    string // https://host[:port]; http only for loopback
	S3Region      string
	S3AccessKeyID string
	S3SecretKey   string
}

func OpenStore(c StoreConfig) (Store, error) {
	rest, isS3 := strings.CutPrefix(c.Target, "s3://")
	if !isS3 {
		if c.Target == "" {
			return nil, errors.New("no backup target configured")
		}
		if err := os.MkdirAll(c.Target, 0700); err != nil {
			return nil, err
		}
		return localStore(c.Target), nil
	}
	bucket, prefix, _ := strings.Cut(rest, "/")
	if prefix = strings.Trim(prefix, "/"); prefix != "" {
		prefix += "/"
	}
	u, err := url.Parse(c.S3Endpoint)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return nil, errors.New("S3 endpoint must be an http(s) URL")
	}
	client, err := minio.New(u.Host, &minio.Options{
		Creds: credentials.NewStaticV4(c.S3AccessKeyID, c.S3SecretKey, ""), Secure: u.Scheme == "https", Region: c.S3Region,
	})
	if err != nil {
		return nil, err
	}
	return &s3Store{client: client, bucket: bucket, prefix: prefix}, nil
}

type localStore string

func (d localStore) Put(ctx context.Context, name string, write func(io.Writer) error) (err error) {
	tmp := filepath.Join(string(d), "."+name+".partial")
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			f.Close()
			os.Remove(tmp)
		}
	}()
	if err = write(f); err != nil {
		return err
	}
	if err = f.Sync(); err != nil {
		return err
	}
	if err = f.Close(); err != nil {
		return err
	}
	// A hard link publishes atomically and never replaces an existing archive.
	if err = os.Link(tmp, filepath.Join(string(d), name)); err != nil {
		return err
	}
	_ = os.Remove(tmp)
	dir, err := os.Open(string(d))
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func (d localStore) Open(_ context.Context, name string) (io.ReadCloser, error) {
	if !archiveName.MatchString(name) {
		return nil, fmt.Errorf("not an archive name: %q", name)
	}
	return os.Open(filepath.Join(string(d), name))
}

func (d localStore) List(context.Context) ([]string, error) {
	entries, err := os.ReadDir(string(d))
	if err != nil {
		return nil, err
	}
	var out []string
	for _, e := range entries {
		if e.Type().IsRegular() && archiveName.MatchString(e.Name()) {
			out = append(out, e.Name())
		}
	}
	return out, nil
}

func (d localStore) Delete(_ context.Context, name string) error {
	if !archiveName.MatchString(name) {
		return fmt.Errorf("not an archive name: %q", name)
	}
	return os.Remove(filepath.Join(string(d), name))
}

type s3Store struct {
	client         *minio.Client
	bucket, prefix string
}

// Put streams a multipart upload. An error from write aborts the upload, so no
// object appears under name.
func (s *s3Store) Put(ctx context.Context, name string, write func(io.Writer) error) error {
	pr, pw := io.Pipe()
	werr := make(chan error, 1)
	go func() {
		err := write(pw)
		pw.CloseWithError(err)
		werr <- err
	}()
	_, err := s.client.PutObject(ctx, s.bucket, s.prefix+name, pr, -1,
		minio.PutObjectOptions{ContentType: "application/octet-stream", PartSize: 16 << 20})
	pr.CloseWithError(errors.New("upload ended"))
	if wErr := <-werr; wErr != nil {
		return wErr
	}
	return err
}

func (s *s3Store) Open(ctx context.Context, name string) (io.ReadCloser, error) {
	if !archiveName.MatchString(name) {
		return nil, fmt.Errorf("not an archive name: %q", name)
	}
	return s.client.GetObject(ctx, s.bucket, s.prefix+name, minio.GetObjectOptions{})
}

func (s *s3Store) List(ctx context.Context) ([]string, error) {
	var out []string
	for obj := range s.client.ListObjects(ctx, s.bucket, minio.ListObjectsOptions{Prefix: s.prefix}) {
		if obj.Err != nil {
			return nil, obj.Err
		}
		if name := strings.TrimPrefix(obj.Key, s.prefix); archiveName.MatchString(name) {
			out = append(out, name)
		}
	}
	return out, nil
}

func (s *s3Store) Delete(ctx context.Context, name string) error {
	if !archiveName.MatchString(name) {
		return fmt.Errorf("not an archive name: %q", name)
	}
	return s.client.RemoveObject(ctx, s.bucket, s.prefix+name, minio.RemoveObjectOptions{})
}
