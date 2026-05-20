const vscode = require('vscode');
const fs = require('fs');
const replaceExt = require('replace-ext');
const compileSass = require('./lib/sass.node.spk.js');
const pathModule = require('path');

const CompileSassExtension = function() {

    // Private fields ---------------------------------------------------------

    // Constructor ------------------------------------------------------------
    const getConfiguration = () => vscode.workspace.getConfiguration('easysass-ng');
    const outputChannel = vscode.window.createOutputChannel("EasySassNg");
    
    // Cache for sass files to avoid repeated filesystem scans
    let sassFilesCache = null;
    let cacheValid = false;

    // Private functions ------------------------------------------------------

    // Processes result of css file generation.
    function handleResult(outputPath, result) {

        if (result.status == 0) {

            try {                
                fs.writeFileSync(outputPath, result.text, { flags: "w" });
            } catch (e) {
                outputChannel.appendLine("Failed to generate CSS: " + e);
            }

            outputChannel.appendLine("Successfully generated CSS: " + outputPath);
        }
        else {

            if (result.formatted) {
                outputChannel.appendLine(result.formatted);
            } else if (result.message) {
                outputChannel.appendLine(result.message);
            } else {
                outputChannel.appendLine("Failed to generate CSS from SASS, but the error is unknown.");
            }

            vscode.window.showErrorMessage('EasySassNG: could not generate CSS file. See Output panel for details.');
            outputChannel.show(true);
        }
    }

    // Generates target path for scss/sass file basing on its path
    // and easysass.targetDir setting. If the setting specifies
    // relative path, current workspace folder is used as root.
    function generateTargetPath(path) {

        const configuration = getConfiguration();

        let targetDir = pathModule.dirname(path);
        const filename = pathModule.basename(path);
        if (configuration.targetDir != undefined && configuration.targetDir.length > 0) {

            if (pathModule.isAbsolute(configuration.targetDir)) {
                targetDir = configuration.targetDir;
            } else {
                const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
                if (!workspaceFolder) {
                    throw new Error("Path specified in easysass.targetDir is relative, but there is no open folder in VS Code!");
                }

                targetDir = pathModule.join(workspaceFolder.uri.fsPath, configuration.targetDir);
            }
        }

        return {
            targetDir: targetDir,
            filename: filename
        };
    }

    // Compiles single scss/sass file.
    function compileFile(path) {
        const configuration = getConfiguration();

        const outputPathData = generateTargetPath(path);

        // Iterate through formats from configuration

        if (configuration.formats.length == 0) {
            throw new Error("No formats are specified. Define easysass.formats setting (or remove to use defaults)");
        }

        for (let i = 0; i < configuration.formats.length; i++) {

            const format = configuration.formats[i];
        
            // Evaluate style for sass generator
            let style;
            switch (format.format) {
                case "nested":
                    style = compileSass.Sass.style.nested;
                    break;
                case "compact":
                    style = compileSass.Sass.style.compact;
                    break;
                case "expanded":
                    style = compileSass.Sass.style.expanded;
                    break;
                case "compressed":
                    style = compileSass.Sass.style.compressed;
                    break;
                default:
                    throw new Error(`Invalid format specified for easysass.formats[${i}]. Look at setting's hint for available formats.`);
            }

            // Check target extension
            if (format.extension == undefined || format.extension.length == 0)
                throw new Error(`No extension specified for easysass.formats[${i}].`);

            const targetPath = pathModule.join(outputPathData.targetDir, replaceExt(outputPathData.filename, format.extension));

            // Run the compilation process
            compileSass(path, { style: style }, function(result) {
                handleResult(targetPath, result);
            });
        }        
    }

    function getVSCodeExcludes() {
        const configuration = vscode.workspace.getConfiguration('search');        
        const pattern = Object.keys(configuration.get('exclude')).join(",");
        return pattern ? '{'+pattern+'}' : void 0;
    }

    function getExcludeGlob(){
        const configuration = getConfiguration();
        const pattern = configuration.exclude;
        return pattern ? pattern : getVSCodeExcludes();
    }
    // Checks, if the file matches the exclude regular expression
    function checkExclude(filename) {
        const configuration = getConfiguration();
        return configuration.excludeRegex.length > 0 && new RegExp(configuration.excludeRegex).test(filename);
    }
    
    // Updated regex to support @import, @use, and @forward directives
    const importRegexp = new RegExp(`@(?:import|use|forward)\\s+(['"])(.+?)\\1`, 'g');
    
    /**
     * Resolves a Sass import path considering partial files (_prefix.scss)
     * @param {string} currentDir - Directory of the importing file
     * @param {string} importPath - The path from the import statement
     * @returns {string|null} - Resolved absolute path or null if not found
     */
    function resolveSassImportPath(currentDir, importPath) {
        // Extensions to try
        const extensions = ['', '.scss', '.sass', '.css'];
        // Prefixes to try (for partial files)
        const prefixes = ['', '_'];
        
        for (const ext of extensions) {
            for (const prefix of prefixes) {
                const testPath = pathModule.resolve(currentDir, `${prefix}${importPath}${ext}`);
                try {
                    if (fs.existsSync(testPath) && fs.statSync(testPath).isFile()) {
                        return testPath;
                    }
                } catch (e) {
                    // Ignore errors and continue trying other combinations
                }
            }
        }
        return null;
    }
    
    async function getRelatedFiles(filepath) {
        const files = await findAllSassFiles();
        const results = [];
        const processedFiles = new Set();
        
        for (const file of files) {
            if (filepath.startsWith(file.fsPath)) {
                continue;
            }
            
            if (processedFiles.has(file.fsPath)) {
                continue;
            }
            processedFiles.add(file.fsPath);
            
            // Read file content once instead of line-by-line streaming
            let content;
            try {
                content = fs.readFileSync(file.fsPath, 'utf8');
            } catch (e) {
                // Skip files that can't be read
                continue;
            }
            
            const currentDir = pathModule.dirname(file.fsPath);
            let match;
            
            // Reset regex lastIndex
            importRegexp.lastIndex = 0;
            
            while ((match = importRegexp.exec(content)) !== null) {
                const importPath = match[2];
                // Skip URL imports and other non-file imports
                if (importPath.startsWith('http://') || importPath.startsWith('https://') || importPath.startsWith('data:')) {
                    continue;
                }
                
                const absPath = resolveSassImportPath(currentDir, importPath);
                
                if (absPath && filepath.startsWith(absPath)) {
                    results.push(file);
                    break; // Found a match, no need to continue searching this file
                }
            }
        }
        return results;
    }
    /**
     * 
     * @returns {(uri:vscode.Uri)=>boolean}
     */
    function useExcludeMatcher(){
        const configuration = getConfiguration();
        const excludeRegex = configuration.excludeRegex.length > 0 ? new RegExp(configuration.excludeRegex) : null;
        if (excludeRegex) {
            return (uri)=>{
                const filename = pathModule.basename(uri.fsPath);
                return excludeRegex.test(filename);
            };
        }
        return ()=> false;
    }
    /**
     * 
     * @param {vscode.URI[]} files 
     */
    function compileFiles(files){
        if(!Array.isArray(files) || files.length == 0){
            return;
        }
        const checkExclude = useExcludeMatcher();
        try {
            for (let i = 0; i < files.length; i++) {
                if (checkExclude(files[i])) {
                    outputChannel.appendLine("File " + pathModule.basename(files[i].fsPath) + " is excluded from building to CSS. Check easysass.excludeRegex setting.");
                    continue;
                }
                compileFile(files[i].fsPath);
            }
        }
        catch (e) {
            vscode.window.showErrorMessage('EasySass: could not generate CSS file: ' + e.message);
        }  
    }

    /**
     * 查找工作目录中的所有sass文件，过滤掉node_modules目录下的文件，以及excludeRegex匹配到的文件
     * @returns {Promise<vscode.Uri[]>}
     */
    async function findAllSassFiles(){
        const files = await vscode.workspace.findFiles("**/*.s[ac]ss", getExcludeGlob());
        const excludeMatcher = useExcludeMatcher();
        return files.filter(file => !excludeMatcher(file));
    }

    // Public -----------------------------------------------------------------

    return {

        OnSave: async function (document) {
            outputChannel.clear();
            try {
                const configuration = getConfiguration();
                const filename = pathModule.basename(document.fileName);
                if (configuration.compileAfterSave) {
                    const lowerCase = filename.toLocaleLowerCase();
                    if (lowerCase.endsWith('.scss') || lowerCase.endsWith('.sass')) {
                        if (!checkExclude(filename)) {
                            compileFile(document.fileName);                
                        } else {
                            outputChannel.appendLine("File " + document.fileName + " is excluded from building to CSS. Check easysass.excludeRegex setting.");
                        }
                        // 编译引用本文件的sass文件
                        if(configuration.compileRelatedFiles){
                            const relatedFiles = await getRelatedFiles(document.fileName);
                            if(relatedFiles && relatedFiles.length > 0){
                                outputChannel.appendLine("Do compile related files: ")
                                compileFiles(relatedFiles);
                            }
                        }
                    }
                }
            }
            catch (e) {
                vscode.window.showErrorMessage('EasySass: could not generate CSS file: ' + e.message);
                outputChannel.appendLine('EasySass: could not generate CSS file: ' + e.message);
                outputChannel.appendLine(e.stack);
            }
        },
        CompileAll: function() {
            outputChannel.clear();
            outputChannel.appendLine('EasySass: do compile all files action.');
            findAllSassFiles().then(compileFiles);            
        }
    };
};

function activate(context) {

    const extension = CompileSassExtension();

    vscode.workspace.onDidSaveTextDocument(function(document) { extension.OnSave(document) });

    const disposable = vscode.commands.registerCommand('easysass-ng.compileAll', function() {
        extension.CompileAll();
    });

    context.subscriptions.push(disposable);
}

function deactivate() {
}

exports.activate = activate;
exports.deactivate = deactivate;
