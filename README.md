# Prometheus Notes

A Chrome extension for reading, downloading and printing PDFs and page images from supported coaching sites.

[Supported sites](SS.txt)

## Install in Chrome

1. Download and extract the ZIP from [the latest GitHub release](https://github.com/ExplorerAC/Prometheus-Notes/releases/latest).
2. Open **chrome://extensions**, enable **Developer mode**, and choose **Load unpacked**.
3. Select the extracted folder containing **manifest.json**. If Chrome already points to that folder, choose **Reload** on the extension card.

To run directly from this repository, select the repository folder in **Load unpacked**.

## Use the extension

- Open a lecture on a supported coaching site and choose **Scan Pages**. The scan continues when the popup closes, and reopening the popup restores the current tab's results.
- Click a filename to open the reader. Download the original, compress compatible oversized images, or export a Print Ready PDF. **Download All** starts an original-file download for each visible result.
- The Settings gear contains the file filter, original filename preference, naming style and default A4 layout. The theme switch applies to the popup, reader and print preview controls.
- For an image-only lecture, choose **View page images**, select and order the images, and choose **Combine images** to open the resulting PDF.

## Print and export

Open **Print Ready** to preview two or three slides per portrait A4 sheet. **Invert colours** starts on and gives dark slides white backgrounds with distinct ink colours. Enter a page range if you want to print a subset. **Save PDF** and **Print** use the rendered preview sheets. Print Ready is disabled for PDFs whose pages already use A4 or US Legal paper.

To try the viewer with your own file, open the popup from a regular Chrome tab and choose **Open local PDF**.

PDF rendering, compression, OCR and ink conversion run locally. Compression preserves the existing text and vector content and reports the exact before-and-after file sizes. Chrome saves files in the **Prometheus Notes** downloads folder.

## Copyright disclaimer

Use Prometheus Notes only to save materials you have permission to download. Respect copyright and the site's terms. Obtain the rights holder's permission before sharing, uploading or redistributing protected course materials.

## License

The extension code is available under the [MIT License](LICENSE). Bundled dependencies retain their [own licenses](vendor/README.md).
