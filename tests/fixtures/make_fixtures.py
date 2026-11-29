"""Builds test files that carry identifying details in every place the cleaners handle.
Every planted detail contains the word SECRET, so a test can search for it.
Run: python3 -I tests/fixtures/make_fixtures.py   (needs Pillow)"""
import io, os, zipfile
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
def out(name): return os.path.join(HERE, name)
FIXED = (1980, 1, 1, 0, 0, 0)

# --- JPEG with EXIF: GPS position, camera, owner, date, and an EXIF orientation of 6 (rotated).
img = Image.new("RGB", (64, 32), (200, 30, 30))
exif = Image.Exif()
exif[0x010F] = "SECRET-CAMERA-MAKER"        # Make
exif[0x0110] = "SECRET-CAMERA-MODEL"        # Model
exif[0x013B] = "SECRET-AUTHOR-NAME"         # Artist
exif[0x0132] = "2026:11:29 10:00:00"        # DateTime
exif[0x0112] = 6                            # Orientation: rotate 90
gps = {1: "S", 2: (1.0, 17.0, 30.0), 3: "E", 4: (36.0, 49.0, 0.0)}
exif[0x8825] = gps
img.save(out("photo.jpg"), "JPEG", exif=exif.tobytes(), comment=b"SECRET-JPEG-COMMENT")

# --- PNG with text chunks.
from PIL import PngImagePlugin
info = PngImagePlugin.PngInfo()
info.add_text("Author", "SECRET-AUTHOR-NAME")
info.add_text("Comment", "SECRET-PNG-COMMENT")
Image.new("RGBA", (40, 40), (0, 0, 255, 128)).save(out("picture.png"), "PNG", pnginfo=info)

def write_zip(path, entries, first=None):
    with zipfile.ZipFile(path, "w") as z:
        if first:
            zi = zipfile.ZipInfo(first[0], FIXED); zi.compress_type = zipfile.ZIP_STORED
            z.writestr(zi, first[1])
        for name, data in entries:
            zi = zipfile.ZipInfo(name, (2026, 11, 29, 10, 0, 0)); zi.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(zi, data)

CORE = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" '
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        '<dc:creator>SECRET-AUTHOR-NAME</dc:creator><cp:lastModifiedBy>SECRET-EDITOR-NAME</cp:lastModifiedBy>'
        '<dc:title>SECRET-TITLE</dc:title><cp:keywords>SECRET-KEYWORDS</cp:keywords>'
        '<dcterms:created xsi:type="dcterms:W3CDTF">2026-11-29T10:00:00Z</dcterms:created></cp:coreProperties>')
APP = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
       '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
       '<Company>SECRET-COMPANY</Company><Manager>SECRET-MANAGER</Manager><Application>Microsoft Office Word</Application></Properties>')
CUSTOM = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
          '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" '
          'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
          '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Owner"><vt:lpwstr>SECRET-CUSTOM-OWNER</vt:lpwstr></property></Properties>')
W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

docx_types = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  '<Default Extension="xml" ContentType="application/xml"/>'
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
  '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>'
  '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
  '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
  '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>')
docx_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
  '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>'
  '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>'
  '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/custom-properties" Target="docProps/custom.xml"/></Relationships>')
document = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>'
  '<w:p><w:r><w:t>VISIBLE-BODY-TEXT</w:t></w:r></w:p>'
  '<w:p><w:commentRangeStart w:id="0"/><w:ins w:id="1" w:author="SECRET-AUTHOR-NAME" w:date="2026-11-29T10:00:00Z"><w:r><w:t>inserted</w:t></w:r></w:ins>'
  '<w:del w:id="2" w:author="SECRET-EDITOR-NAME" w:date="2026-11-29T10:00:00Z"><w:r><w:delText>deleted</w:delText></w:r></w:del>'
  '<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p></w:body></w:document>')
comments = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments {W}>'
  '<w:comment w:id="0" w:author="SECRET-COMMENTER" w:initials="SC" w:date="2026-11-29T10:00:00Z">'
  '<w:p><w:r><w:t>SECRET-COMMENT-TEXT</w:t></w:r></w:p></w:comment></w:comments>')
people = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  '<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">'
  '<w15:person w15:author="SECRET-COMMENTER"><w15:presenceInfo w15:providerId="AD" w15:userId="SECRET-USER-ID"/></w15:person></w15:people>')
settings = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings {W} '
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:attachedTemplate r:id="rId1"/></w:settings>')
settings_rels = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/attachedTemplate" '
  'Target="file:///C:/Users/SECRETUSER/AppData/Roaming/Microsoft/Templates/Normal.dotm" TargetMode="External"/></Relationships>')
docx = [("[Content_Types].xml", docx_types), ("_rels/.rels", docx_rels), ("word/document.xml", document),
        ("word/comments.xml", comments), ("word/people.xml", people), ("word/settings.xml", settings),
        ("word/_rels/settings.xml.rels", settings_rels), ("docProps/core.xml", CORE), ("docProps/app.xml", APP),
        ("docProps/custom.xml", CUSTOM)]
write_zip(out("report.docx"), docx)
write_zip(out("macro.docx"), docx + [("word/vbaProject.bin", b"\0VBA")])

xlsx_types = docx_types.replace("/word/document.xml", "/xl/workbook.xml").replace(
  "wordprocessingml.document.main+xml", "spreadsheetml.sheet.main+xml").replace(
  '<Override PartName="/word/comments.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"/>', "")
xlsx_rels = docx_rels.replace("word/document.xml", "xl/workbook.xml")
X = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
workbook = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook {X} '
  'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:x15ac="http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac">'
  '<mc:AlternateContent><mc:Choice Requires="x15"><x15ac:absPath url="C:\\Users\\SECRETUSER\\Documents\\" '
  'xmlns:x15ac="http://schemas.microsoft.com/office/spreadsheetml/2010/11/ac"/></mc:Choice></mc:AlternateContent>'
  '<sheets><sheet name="Sheet1" sheetId="1"/></sheets></workbook>')
sheet = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet {X}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>VISIBLE-BODY-TEXT</t></is></c></row></sheetData></worksheet>'
xcomments = (f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><comments {X}><authors><author>SECRET-COMMENTER</author></authors>'
  '<commentList><comment ref="A1" authorId="0"><text><r><t>SECRET-COMMENT-TEXT</t></r></text></comment></commentList></comments>')
persons = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">'
  '<person displayName="SECRET-COMMENTER" id="{1}" userId="SECRET-USER-ID" providerId="AD"/></personList>')
threaded = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments">'
  '<threadedComment ref="A1" dT="2026-11-29T10:00:00.00" personId="{1}" id="{2}"><text>SECRET-THREADED-TEXT</text></threadedComment></ThreadedComments>')
table = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><table {X} id="1" name="KeepTable" displayName="KeepTable" ref="A1:A1"/>'
write_zip(out("sheet.xlsx"), [("[Content_Types].xml", xlsx_types), ("_rels/.rels", xlsx_rels), ("xl/workbook.xml", workbook),
  ("xl/worksheets/sheet1.xml", sheet), ("xl/comments1.xml", xcomments), ("xl/persons/person.xml", persons),
  ("xl/threadedComments/threadedComment1.xml", threaded), ("xl/tables/table1.xml", table),
  ("docProps/core.xml", CORE), ("docProps/app.xml", APP)])

O = ('xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
     'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" '
     'xmlns:config="urn:oasis:names:tc:opendocument:xmlns:config:1.0"')
meta = (f'<?xml version="1.0" encoding="UTF-8"?><office:document-meta {O} office:version="1.3"><office:meta>'
        '<meta:initial-creator>SECRET-AUTHOR-NAME</meta:initial-creator><dc:creator>SECRET-EDITOR-NAME</dc:creator>'
        '<meta:generator>LibreOffice/7.6</meta:generator><dc:title>SECRET-TITLE</dc:title></office:meta></office:document-meta>')
content = (f'<?xml version="1.0" encoding="UTF-8"?><office:document-content {O} office:version="1.3"><office:body><office:text>'
  '<text:tracked-changes><text:changed-region text:id="ct1"><text:insertion><office:change-info>'
  '<dc:creator>SECRET-EDITOR-NAME</dc:creator><dc:date>2026-11-29T10:00:00</dc:date></office:change-info></text:insertion></text:changed-region></text:tracked-changes>'
  '<text:p>VISIBLE-BODY-TEXT<office:annotation><dc:creator>SECRET-COMMENTER</dc:creator><dc:date>2026-11-29T10:00:00</dc:date>'
  '<meta:creator-initials>SC</meta:creator-initials><text:p>SECRET-COMMENT-TEXT</text:p></office:annotation></text:p>'
  '</office:text></office:body></office:document-content>')
odt_settings = (f'<?xml version="1.0" encoding="UTF-8"?><office:document-settings {O} office:version="1.3"><office:settings>'
  '<config:config-item-set config:name="ooo:configuration-settings">'
  '<config:config-item config:name="PrinterName" config:type="string">SECRET-PRINTER</config:config-item>'
  '<config:config-item config:name="PrinterSetup" config:type="base64Binary">U0VDUkVULVBSSU5URVI=</config:config-item>'
  '</config:config-item-set></office:settings></office:document-settings>')
manifest = ('<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">'
  '<manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/>'
  '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>'
  '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>'
  '<manifest:file-entry manifest:full-path="settings.xml" manifest:media-type="text/xml"/></manifest:manifest>')
write_zip(out("letter.odt"), [("content.xml", content), ("meta.xml", meta), ("settings.xml", odt_settings),
  ("META-INF/manifest.xml", manifest)], first=("mimetype", "application/vnd.oasis.opendocument.text"))

with open(out("notes.txt"), "w", encoding="utf-8") as f: f.write("VISIBLE-BODY-TEXT\nPlain notes.\n")
with open(out("program.exe"), "wb") as f: f.write(b"MZ\x90\x00" + b"\x00" * 60)
print("fixtures written")
