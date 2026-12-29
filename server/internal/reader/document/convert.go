package document

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"iread/server/internal/formats"
)

const (
	conversionTimeout = 90 * time.Second
	maxSourceBytes    = 64 << 20
)

var (
	ErrIsolation         = errors.New("Writer isolation unavailable")
	ErrWriterUnavailable = errors.New("LibreOffice Writer is unavailable")
	ErrConversionFailed  = errors.New("document preview conversion failed")
	ErrConversionSize    = errors.New("document preview exceeds size limit")
)

const writerProfile = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>2</value></prop>
    <prop oor:name="Field" oor:op="fuse"><value>false</value></prop>
    <prop oor:name="Chart" oor:op="fuse"><value>false</value></prop>
  </item>
</oor:items>`

var writerFilters = map[string]string{
	formats.FormatDOCX: "MS Word 2007 XML",
	formats.FormatDOC:  "MS Word 97",
	formats.FormatRTF:  "Rich Text Format",
	formats.FormatODT:  "writer8",
}

// Convert runs in the serialized index worker and publishes into the derived cache.
// Writer receives a copy of the source and its own profile.
func Convert(ctx context.Context, cacheDir, bookID, originalSHA string, indexVersion int64, original *os.File, format string) (Preview, error) {
	filter, office := writerFilters[format]
	dir, valid := previewDir(bookID, originalSHA, indexVersion)
	if !valid || !office || cacheDir == "" {
		return Preview{}, ErrConversionFailed
	}
	writer, err := writerExecutable()
	if err != nil {
		return Preview{}, ErrWriterUnavailable
	}
	ctx, cancel := context.WithTimeout(ctx, conversionTimeout)
	defer cancel()
	target := filepath.Join(cacheDir, dir)
	parent := filepath.Dir(target)
	if err := os.MkdirAll(parent, 0o700); err != nil {
		return Preview{}, ErrConversionFailed
	}
	work, err := os.MkdirTemp(parent, ".convert-")
	if err != nil {
		return Preview{}, ErrConversionFailed
	}
	defer os.RemoveAll(work)
	profile := filepath.Join(work, "profile")
	output := filepath.Join(work, "result")
	localSource := filepath.Join(work, "preview."+format)
	if err := prepareConversion(original, localSource, profile, output); err != nil {
		return Preview{}, err
	}
	if err := runWriter(ctx, writer, work, profile, output, localSource, filter); err != nil {
		return Preview{}, err
	}
	preview, err := verifyPDF(ctx, filepath.Join(output, "preview.pdf"))
	if err != nil {
		return Preview{}, err
	}
	manifest, err := json.Marshal(preview)
	if err != nil || os.WriteFile(filepath.Join(output, "preview.json"), manifest, 0o600) != nil {
		return Preview{}, ErrConversionFailed
	}
	if err := ctx.Err(); err != nil {
		return Preview{}, err
	}
	// A previously interrupted attempt might have written this uncommitted version.
	// No readers open it until the database's index version advances.
	if os.RemoveAll(target) != nil || os.Rename(output, target) != nil {
		return Preview{}, ErrConversionFailed
	}
	return preview, nil
}

func prepareConversion(original *os.File, localSource, profile, output string) error {
	if os.MkdirAll(filepath.Join(profile, "user"), 0o700) != nil ||
		os.Mkdir(output, 0o700) != nil ||
		os.WriteFile(filepath.Join(profile, "user", "registrymodifications.xcu"), []byte(writerProfile), 0o600) != nil {
		return ErrConversionFailed
	}
	info, err := original.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return ErrConversionFailed
	}
	if info.Size() > maxSourceBytes {
		return ErrConversionSize
	}
	copyFile, err := os.OpenFile(localSource, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o400)
	if err != nil {
		return ErrConversionFailed
	}
	written, copyErr := io.Copy(copyFile, io.NewSectionReader(original, 0, maxSourceBytes+1))
	if err := copyFile.Close(); err != nil || copyErr != nil || written != info.Size() {
		return ErrConversionFailed
	}
	return nil
}

// oosplash 强制使用共享 /tmp 管道，直接调用同目录中的 Writer 二进制。
func writerExecutable() (string, error) {
	link, err := exec.LookPath("soffice")
	if err != nil {
		return "", err
	}
	launcher, err := filepath.EvalSymlinks(link)
	if err != nil {
		return "", err
	}
	return exec.LookPath(filepath.Join(filepath.Dir(launcher), "soffice.bin"))
}

func WriterStatus() string {
	if _, err := writerExecutable(); err != nil {
		return "missing"
	}
	if !checkWriterIsolation() {
		return "isolation_unavailable"
	}
	return "available"
}

func runWriter(ctx context.Context, writer, work, profile, output, input, filter string) error {
	profileURL := url.URL{Scheme: "file", Path: filepath.ToSlash(profile)}
	// 独立配置首次初始化时 Writer 以 81 请求重启。共用原始超时，最多重启一次。
	for attempt := 0; attempt < 2; attempt++ {
		cmd := exec.CommandContext(ctx, writer,
			"-env:UserInstallation="+profileURL.String(), "--headless", "--nologo", "--nodefault", "--norestore",
			"--infilter="+filter, "--convert-to", "pdf:writer_pdf_Export", "--outdir", output, input)
		cmd.Dir = work
		// Do not pass application secrets or the user's desktop/home environment to Writer.
		cmd.Env = []string{
			"PATH=" + os.Getenv("PATH"), "HOME=" + work, "TMPDIR=" + work, "LANG=C.UTF-8",
			"SAL_USE_VCLPLUGIN=svp", "SAL_DISABLE_OPENCL=1",
		}
		if err := wrapWriter(cmd); err != nil {
			return err
		}
		configureWriterCancellation(cmd)
		if err := cmd.Run(); err != nil {
			if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == 81 && attempt == 0 {
				continue
			}
			if cmd.ProcessState != nil && cmd.ProcessState.ExitCode() == isolationExit {
				return ErrIsolation
			}
			if ctx.Err() != nil {
				return ctx.Err()
			}
			return ErrConversionFailed
		}
		return ctx.Err()
	}
	return ErrConversionFailed
}

func verifyPDF(ctx context.Context, path string) (Preview, error) {
	file, err := os.Open(path)
	if err != nil {
		return Preview{}, ErrConversionFailed
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Size() <= 0 {
		return Preview{}, ErrConversionFailed
	}
	if info.Size() > maxPreviewBytes {
		return Preview{}, ErrConversionSize
	}
	validated, err := formats.ValidateFile(ctx, file, formats.FormatPDF)
	if err != nil || !validated.Readable || validated.PageCount <= 0 {
		return Preview{}, ErrConversionFailed
	}
	hash := sha256.New()
	if written, err := io.Copy(hash, io.LimitReader(file, maxPreviewBytes+1)); err != nil || written != info.Size() {
		return Preview{}, ErrConversionFailed
	}
	return Preview{SHA256: hex.EncodeToString(hash.Sum(nil)), ByteSize: info.Size(), Pages: validated.PageCount}, nil
}
