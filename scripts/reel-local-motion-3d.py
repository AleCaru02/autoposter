"""Parameterised local Eevee shots for the Reel studio."""

import argparse
import math
import os
import sys
from pathlib import Path

import bpy
from mathutils import Vector


args_parser = argparse.ArgumentParser()
args_parser.add_argument("--shot", choices=("message", "photo", "key", "route", "send", "check"), required=True)
args_parser.add_argument("--frames", type=int, required=True)
args_parser.add_argument("--palette", nargs=2, default=["#184633", "#d9a64c"])
args_parser.add_argument("--output", required=True)
args_parser.add_argument("--preview", type=float)
args = args_parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
scene = bpy.context.scene
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.delete(use_global=False)
scene.render.engine = "BLENDER_EEVEE_NEXT"
scene.render.resolution_x = 756
scene.render.resolution_y = 1344
scene.render.resolution_percentage = 100
scene.render.fps = 30
scene.frame_start = 1
scene.frame_end = max(1, args.frames)
scene.eevee.taa_render_samples = 12 if args.preview is None else 24
scene.render.film_transparent = False
scene.view_settings.view_transform = "AgX"
scene.view_settings.look = "AgX - Medium High Contrast"
scene.world.color = (0.18, 0.18, 0.18)
FONT_DIR = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
reg_file = FONT_DIR / "segoeui.ttf"
bold_file = FONT_DIR / "segoeuib.ttf"
REG = bpy.data.fonts.load(str(reg_file)) if reg_file.is_file() else None
BOLD = bpy.data.fonts.load(str(bold_file)) if bold_file.is_file() else REG


def linear_color(code):
    s = code.lstrip("#")
    values = [int(s[i:i + 2], 16) / 255 for i in (0, 2, 4)]
    return tuple(v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4 for v in values)


def material(name, color, metallic=0, roughness=.42, glow=0, grain=0):
    mat = bpy.data.materials.new(name)
    mat.diffuse_color = (*linear_color(color), 1)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = mat.diffuse_color
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Emission Color"].default_value = mat.diffuse_color
    shader.inputs["Emission Strength"].default_value = glow
    if grain:
        noise = mat.node_tree.nodes.new("ShaderNodeTexNoise")
        noise.inputs["Scale"].default_value = 115
        noise.inputs["Detail"].default_value = 1.8
        bump = mat.node_tree.nodes.new("ShaderNodeBump")
        bump.inputs["Strength"].default_value = grain
        bump.inputs["Distance"].default_value = .007
        mat.node_tree.links.new(noise.outputs["Fac"], bump.inputs["Height"])
        mat.node_tree.links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    return mat


green = material("Bosco", args.palette[0], .13, .33, grain=.12)
leaf = material("Salvia", "#83a98b", .05, .43)
dark = material("Vetro scuro", "#101e1c", .24, .26)
ivory = material("Calcare caldo", "#e7d8b8", 0, .63, grain=.25)
paper = material("Carta", "#f7edd6", 0, .43, .14)
screen = material("Display", "#dff7e7", .03, .29, .45)
ink = material("Inchiostro", "#173e32", 0, .48, .11)
brass = material("Ottone satinato", args.palette[1], .66, .29, grain=.07)
copper = material("Rame", "#b36b46", .42, .34)
paving = material("Pietra", "#687668", 0, .82)
warm = material("Luce ambra", "#ffcb81", 0, .42, 2.6)
signal = material("Luce salvia", "#bdeab3", 0, .35, 1.6)


def attach(obj, parent, xyz):
    obj.parent = parent
    obj.location = xyz
    return obj


def empty(name, xyz=(0, 0, 0), parent=None):
    obj = bpy.data.objects.new(name, None)
    scene.collection.objects.link(obj)
    return attach(obj, parent, xyz)


def shade(obj, mat):
    obj.data.materials.append(mat)
    return obj


def cube(name, xyz, dimensions, mat, radius=.04, parent=None):
    bpy.ops.mesh.primitive_cube_add(size=1)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    if radius:
        edge = obj.modifiers.new("Smusso", "BEVEL")
        edge.width = radius
        edge.segments = 3
        obj.modifiers.new("Normali levigate", "WEIGHTED_NORMAL")
    return shade(attach(obj, parent, xyz), mat)


def disc(name, xyz, radius, depth, mat, front=False, parent=None):
    bpy.ops.mesh.primitive_cylinder_add(vertices=40, radius=radius, depth=depth)
    obj = bpy.context.object
    obj.name = name
    if front:
        obj.rotation_euler.x = math.pi / 2
    edge = obj.modifiers.new("Smusso", "BEVEL")
    edge.width = min(depth / 4, .014)
    edge.segments = 3
    obj.modifiers.new("Normali levigate", "WEIGHTED_NORMAL")
    return shade(attach(obj, parent, xyz), mat)


def label(words, xyz, size, mat=ink, aligned="LEFT", parent=None, bold=False):
    data = bpy.data.curves.new(words, "FONT")
    data.body = words
    data.size = size
    data.align_x = aligned
    data.align_y = "CENTER"
    data.extrude = .0008
    font = BOLD if bold else REG
    if font:
        data.font = font
    obj = bpy.data.objects.new(words, data)
    scene.collection.objects.link(obj)
    obj.rotation_euler.x = math.pi / 2
    return shade(attach(obj, parent, xyz), mat)


def line(name, points, radius, mat, parent=None):
    data = bpy.data.curves.new(name, "CURVE")
    data.dimensions = "3D"
    data.bevel_depth = radius
    data.bevel_resolution = 3
    spline = data.splines.new("POLY")
    spline.points.add(len(points) - 1)
    for point, position in zip(spline.points, points):
        point.co = (*position, 1)
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    return shade(attach(obj, parent, (0, 0, 0)), mat)


def keys(obj, prop, poses, linear=False):
    for moment, value in poses:
        setattr(obj, prop, value)
        obj.keyframe_insert(data_path=prop, frame=1 + moment * (scene.frame_end - 1))
    for curve in obj.animation_data.action.fcurves:
        for point in curve.keyframe_points:
            point.interpolation = "LINEAR" if linear else "BEZIER"
            point.handle_left_type = point.handle_right_type = "AUTO_CLAMPED"


def camera(positions, target, lens):
    cam_data = bpy.data.cameras.new("Lente")
    cam_data.lens = lens
    cam = bpy.data.objects.new("Camera", cam_data)
    scene.collection.objects.link(cam)
    aim = empty("Punto di interesse", target)
    view = cam.constraints.new("TRACK_TO")
    view.track_axis = "TRACK_NEGATIVE_Z"
    view.up_axis = "UP_Y"
    view.target = aim
    keys(cam, "location", positions, linear=len(positions) == 2)
    scene.camera = cam
    return aim


def area(name, xyz, power, hue, size, target):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = power
    data.shape = "DISK"
    data.size = size
    data.color = hue
    obj = bpy.data.objects.new(name, data)
    scene.collection.objects.link(obj)
    obj.location = xyz
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()
    return data


def studio(backdrop, subject=(0, 0, 1)):
    cube("Piano", (0, 0, -.09), (200, 200, .15), backdrop, 0)
    cube("Fondale", (0, 9.0, 8.0), (65, .25, 16.3), backdrop, .12)
    area("Luce principale", (-3.7, -4.4, 6), 1150, (1, .84, .66), 4.5, subject)
    area("Riempimento", (3, -2.7, 3.6), 310, (.62, .83, 1), 3.2, subject)
    return area("Controluce", (1.6, 3.6, 5), 1100, (.72, 1, .86), 3.1, subject)


def check_mark(x, y, z, size, parent=None):
    mark = empty("Conferma", (x, y, z), parent)
    disc("Medaglione", (0, 0, 0), size, .027, leaf, True, mark)
    line("Spunta", [(-size * .43, -.021, 0), (-size * .12, -.021, -size * .28), (size * .46, -.021, size * .29)],
         size * .095, dark, mark)
    return mark


def rise(obj, moment):
    keys(obj, "scale", [(0, (.001,) * 3), (moment, (.001,) * 3), (moment + .095, (1.08,) * 3), (moment + .19, (1,) * 3)])


def handset(parent, final=False):
    cube("Scocca", (0, 0, 0), (1.38, .20, 2.45), brass, .09, parent)
    cube("Vetro", (0, -.098, 0), (1.33, .045, 2.39), dark, .08, parent)
    cube("Schermo", (0, -.123, 0), (1.22, .018, 2.27), screen, .065, parent)
    cube("Altoparlante", (0, -.137, 1.028), (.24, .022, .035), dark, .014, parent)
    label("CHECK-IN" if not final else "ISTRUZIONI", (-.48, -.146, .79), .105, parent=parent, bold=True)
    label("Il tuo arrivo" if not final else "Arrivo in autonomia", (-.48, -.146, .59), .085, parent=parent)
    for i, words in enumerate(("Foto dell’ingresso", "Ritiro della chiave", "Percorso da seguire")):
        offset = .30 - i * .29
        cube("Riga messaggio", (0, -.147, offset), (1.02, .024, .20), paper, .077, parent)
        disc("Indicatore", (-.415, -.167, offset), .034, .012, green, True, parent)
        label(words, (-.34, -.167, offset), .068, parent=parent)
    cube("Barra software", (0, -.139, -.967), (.49, .015, .034), dark, .015, parent)


def message(final=False):
    backdrop = ivory if final else green
    rim = studio(backdrop, (0, 0, 1.13 if final else 1.4))
    phone = empty("Telefono", (0, 0, 1.47))
    handset(phone, final)
    if final:
        keys(phone, "location", [(0, (.2, .15, 1.14)), (1, (-.13, 0, 1.11))])
        keys(phone, "rotation_euler", [(0, (-.72, .03, -.35)), (1, (-.62, .02, -.12))])
        camera([(0, (3.4, -5.9, 6.4)), (1, (2.1, -6.5, 5.7))], (0, 0, 1.16), 58)
    else:
        keys(phone, "rotation_euler", [(0, (-.07, .12, -.48)), (.52, (-.045, -.06, -.22)), (1, (-.03, -.095, -.13))])
        camera([(0, (3.5, -6.9, 3.25)), (1, (2.07, -6.38, 2.99))], (0, 0, 1.54), 57)

    banner = empty("Messaggio in arrivo", (2.4, -.35, 2.12 if not final else 2.06))
    cube("Notifica", (0, 0, 0), (1.60, .12, .48), green, .079, banner)
    label("AGGIORNATO" if final else "PRIMA DELL’ARRIVO", (-.66, -.067, .092), .096, paper, parent=banner, bold=True)
    label("Invia il messaggio" if final else "Manda le istruzioni", (-.66, -.067, -.079), .080, paper, parent=banner)
    keys(banner, "location", [(0, (2.4, -.35, 2.15)), (.23, (1.86, -.46, 2.05)),
                              (.56, (.40, -.77, 1.94)), (1, (.27, -.82, 1.95))])
    keys(banner, "rotation_euler", [(0, (-.12, .035, .12)), (1, (-.05, 0, .045))])
    mark = check_mark(.77, -.91, 1.57, .17)
    rise(mark, .68)
    keys(rim, "energy", [(0, 760), (.60, 1100), (1, 960)])


def building():
    cube("Facciata", (0, 1.15, 2.95), (6.2, 1.6, 5.9), ivory, .04)
    cube("Fascia orizzontale", (0, .28, 4.24), (6.42, .29, .16), paper, .028)
    cube("Basamento", (0, .14, .25), (6.35, .37, .49), paving, .02)
    cube("Portale esterno", (0, .19, 1.84), (2.67, .52, 3.50), paper, .16)
    cube("Rientranza", (0, -.087, 1.82), (2.3, .11, 3.28), dark, .11)
    cube("Vano caldo", (0, -.153, 1.68), (2.02, .016, 2.96), warm, .04)
    cube("Sopraluce", (0, -.16, 3.03), (1.92, .08, .42), dark, .056)
    hinge = empty("Cerniera", (-.98, -.22, .17))
    cube("Portone", (.99, 0, 1.36), (1.97, .16, 2.72), green, .04, hinge)
    for width, z in [(.77, .77), (.77, 1.98)]:
        for x in (.46, 1.52):
            cube("Specchiatura", (x, -.092, z), (width, .046, .97), leaf, .036, hinge)
            cube("Pannello laccato", (x, -.118, z), (.68, .025, .86), green, .025, hinge)
    disc("Pomolo", (1.65, -.133, 1.32), .085, .092, brass, True, hinge)
    cube("Targa civico", (1.65, .25, 2.16), (.66, .13, .36), brass, .043)
    label("CIVICO", (1.65, .17, 2.16), .11, paper, "CENTER", bold=True)
    for x in (-1.78, 1.84):
        cube("Applique", (x, .10, 3.02), (.25, .16, .43), dark, .028)
        cube("Diffusore", (x, .006, 3.02), (.16, .09, .29), warm, .024)
    cube("Attacco marciapiede", (0, -.57, .045), (6.4, 1.58, .12), paving, .018)
    return hinge


def entrance(routing=False):
    studio(green, (0, -.2, 1.66))
    hinge = building()
    if routing:
        for idx in range(8):
            cube("Lastra", (0, -1.42 - idx * .66, .021), (2.36, .62, .11), ivory if idx % 2 == 0 else paving, .013)
        points = [(-.83, -5.75, .115), (-.36, -4.24, .115), (0, -3.1, .115), (0, -1.3, .115)]
        trace = line("Percorso luminoso", points, .026, signal)
        keys(trace.data, "bevel_factor_end", [(0, .01), (.14, .05), (.67, .88), (.79, 1)])
        pin = disc("Segnale di avanzamento", (-.83, -5.75, .13), .13, .05, warm)
        keys(pin, "location", [(0, points[0]), (.23, points[1]), (.45, points[2]), (.79, points[-1]), (1, points[-1])])
        keys(hinge, "rotation_euler", [(0, (0, 0, 0)), (.68, (0, 0, 0)), (.94, (0, 0, -1.12)), (1, (0, 0, -1.16))])
        aim = camera([(0, (3.04, -8.67, 6.8)), (.50, (2.05, -6.74, 4.76)), (1, (1.24, -4.98, 3.08))], (0, -3, .4), 35)
        keys(aim, "location", [(0, (0, -3.05, .58)), (.53, (0, -1.88, 1.12)), (1, (0, -.16, 1.60))])
    else:
        aim = camera([(0, (-3.4, -7.9, 3.45)), (1, (-1.53, -7.05, 3.22))], (.34, -.16, 2.06), 52)
        keys(aim, "location", [(0, (.05, -.13, 2.14)), (1, (.49, -.09, 2.06))], linear=True)
        flash = area("Scatto fotografico", (-1.9, -4.2, 3.32), 0, (.82, .93, 1), 2.2, (0, 0, 1.85))
        keys(flash, "energy", [(0, 0), (.51, 0), (.532, 1200), (.584, 0), (1, 0)])
        finder = empty("Mirino dello scatto", (0, .05, -2.05), scene.camera)
        for side in (-1, 1):
            for vertical in (-1, 1):
                line("Angolo del mirino",
                     [(side * .23, vertical * .43, 0), (side * .31, vertical * .43, 0), (side * .31, vertical * .35, 0)],
                     .0038, paper, finder)
        keys(finder, "scale", [(0, (.001,) * 3), (.17, (.001,) * 3), (.26, (1.05,) * 3), (.48, (1,) * 3),
                               (.55, (1,) * 3), (.63, (.001,) * 3), (1, (.001,) * 3)])


def lock_and_key():
    studio(dark, (0, -.24, 1.52))
    panel = material("Porta laccata", "#294f42", .15, .31)
    cube("Porta", (.75, .49, 1.8), (2.9, .8, 3.7), panel, .055)
    for x in (.12, .93, 1.78):
        cube("Scanalatura", (x, .08, 1.8), (.033, .018, 3.51), dark, .006)
    cube("Placca in ottone", (.62, -.01, 1.53), (.82, .17, 1.35), brass, .15)
    cube("Inserto brunito", (.62, -.105, 1.53), (.61, .060, .91), dark, .125)
    for z in (1.07, 1.98):
        disc("Vite", (.62, -.117, z), .055, .029, brass, True)
        cube("Intaglio vite", (.62, -.136, z), (.048, .013, .008), dark, .002)

    # Axis of the real key motion is Y. The tip approaches the face along that axis.
    cylinder = empty("Cilindro della serratura", (.62, -.14, 1.53))
    disc("Corona", (0, 0, 0), .236, .07, brass, True, cylinder)
    disc("Serratura", (0, -.042, 0), .180, .040, copper, True, cylinder)
    disc("Foro", (0, -.066, .028), .069, .017, dark, True, cylinder)
    cube("Fessura", (0, -.076, -.047), (.077, .017, .137), dark, .012, cylinder)

    key = empty("Chiave", (.1, -1.15, 1.58))
    bow = empty("Testa della chiave", (0, -.57, 0), key)
    bpy.ops.mesh.primitive_torus_add(major_radius=.218, minor_radius=.053, major_segments=72, minor_segments=20)
    ring = bpy.context.object
    ring.name = "Anello della chiave"
    for face in ring.data.polygons:
        face.use_smooth = True
    shade(attach(ring, bow, (0, 0, 0)), brass)
    cube("Collo", (0, -.31, 0), (.15, .18, .095), brass, .025, key)
    shaft = [
        (-.068, -.25), (.068, -.25), (.068, .137), (.109, .137), (.109, .223),
        (.065, .223), (.065, .29), (.101, .29), (.101, .367), (.061, .367),
        (.061, .45), (.023, .493), (-.036, .493), (-.068, .461),
    ]
    n = len(shaft)
    mesh = bpy.data.meshes.new("Profilo seghettato")
    mesh.from_pydata([(x, y, z) for z in (-.033, .033) for x, y in shaft],
                     [], [list(range(n - 1, -1, -1)), list(range(n, 2 * n))] +
                     [(i, (i + 1) % n, (i + 1) % n + n, i + n) for i in range(n)])
    mesh.update()
    metal = bpy.data.objects.new("Gambo e denti", mesh)
    scene.collection.objects.link(metal)
    shade(attach(metal, key, (0, 0, 0)), brass)
    edge = metal.modifiers.new("Spigolo fresato", "BEVEL")
    edge.width = .009
    edge.segments = 3
    metal.modifiers.new("Normali levigate", "WEIGHTED_NORMAL")
    line("Guida fresata", [(-.029, -.19, .035), (-.029, .432, .035)], .005, copper, key)
    keys(key, "location", [(0, (.11, -1.23, 1.57)), (.29, (.62, -.95, 1.53)),
                           (.61, (.62, -.36, 1.53)), (1, (.62, -.36, 1.53))])
    keys(key, "rotation_euler", [(0, (.12, .93, -.25)), (.28, (0, math.pi / 2, 0)), (.61, (0, math.pi / 2, 0)),
                                 (.86, (0, math.pi / 2 + 1.25, 0)), (1, (0, math.pi / 2 + 1.25, 0))])
    keys(cylinder, "rotation_euler", [(0, (0, 0, 0)), (.61, (0, 0, 0)), (.86, (0, 1.25, 0)), (1, (0, 1.25, 0))])
    pilot = disc("Indicatore di apertura", (.62, -.134, 1.19), .037, .025, signal, True)
    rise(pilot, .77)
    aim = camera([(0, (3.80, -5.15, 3.36)), (1, (3.02, -4.56, 2.86))], (.35, -.50, 1.56), 58)
    keys(scene.camera.data, "lens", [(0, 47), (.40, 54), (1, 58)])
    keys(aim, "location", [(0, (.09, -.75, 1.55)), (1, (.55, -.34, 1.56))], linear=True)


def checklist():
    studio(green)
    board = empty("Checklist da salvare", (-.08, .07, 1.42))
    cube("Cartellina", (0, 0, 0), (1.99, .115, 2.43), copper, .11, board)
    cube("Foglio", (0, -.081, .012), (1.78, .032, 2.21), paper, .071, board)
    cube("Fermaglio", (0, -.125, 1.056), (.75, .12, .25), brass, .064, board)
    label("PRIMA DELL’ARRIVO", (-.68, -.113, .74), .119, parent=board, bold=True)
    for index, words in enumerate(("Foto e civico", "Dove si ritira la chiave", "Percorso provato")):
        z = .38 - index * .43
        cube("Casella", (-.62, -.113, z), (.212, .036, .212), leaf, .026, board)
        label(words, (-.38, -.12, z), .085, parent=board)
        item = check_mark(-.62, -.153, z, .114, board)
        rise(item, .17 + index * .20)
    line("Filetto", [(-.69, -.13, -.81), (.65, -.13, -.81)], .008, brass, board)
    label("SALVA LA CHECKLIST", (0, -.14, -.95), .089, ink, "CENTER", board, True)
    keys(board, "rotation_euler", [(0, (-.12, .075, -.30)), (1, (-.045, -.025, -.10))])
    camera([(0, (2.86, -6.78, 3.32)), (1, (1.42, -6.36, 3.01))], (0, -.12, 1.50), 57)


if args.shot in ("message", "send"):
    message(final=args.shot == "send")
elif args.shot in ("photo", "route"):
    entrance(routing=args.shot == "route")
elif args.shot == "key":
    lock_and_key()
else:
    checklist()

if args.preview is not None:
    scene.frame_set(1 + round((scene.frame_end - 1) * args.preview))
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = args.output
    bpy.ops.render.render(write_still=True)
else:
    scene.render.image_settings.file_format = "FFMPEG"
    scene.render.ffmpeg.format = "MPEG4"
    scene.render.ffmpeg.codec = "H264"
    scene.render.ffmpeg.constant_rate_factor = "HIGH"
    scene.render.ffmpeg.audio_codec = "NONE"
    scene.render.filepath = args.output
    scene.render.use_file_extension = False
    bpy.ops.render.render(animation=True)
